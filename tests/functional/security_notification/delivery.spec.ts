import { SECURITY_NOTIFICATION_EMAIL_JOB_NAME } from '#constants/security_notification'
import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { deliverSecurityNotification } from '#jobs/security_notification/deliver_security_notification_job'
import { purgeSecurityNotifications } from '#jobs/security_notification/purge_security_notifications_job'
import SecurityNotification from '#models/security_notification'
import { emailQueue } from '#queues/email_queue'
import { DispatchSecurityNotificationsService } from '#services/security_notification/dispatch_security_notifications_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { createTestUser } from '#tests/functional/auth/helpers'
import { settleAll } from '#utils/settle_all'
import ace from '@adonisjs/core/services/ace'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

/** Minutos entre as tentativas aprovados no ADR-0048: seis no total. */
const RETRY_MINUTES = [1, 5, 30, 120, 360]

async function recordPasswordChanged() {
  const { user } = await createTestUser()
  const id = await db.transaction((trx) =>
    new SecurityNotificationsService().record(
      SecurityNotificationType.PASSWORD_CHANGED,
      { userId: user.id, data: { fullName: user.fullName, email: user.email } },
      trx
    )
  )
  return { user, id }
}

async function recordResetLink(expiresAt: DateTime) {
  const { user } = await createTestUser()
  const id = await db.transaction((trx) =>
    new SecurityNotificationsService().record(
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      {
        userId: user.id,
        expiresAt,
        data: {
          fullName: user.fullName,
          email: user.email,
          resetUrl: 'https://missionapp.test/reset-password?token=abc',
          expiresInMinutes: 60,
        },
      },
      trx
    )
  )
  return { user, id }
}

const reload = (id: string) => SecurityNotification.findOrFail(id)

async function queuedJob(id: string, attempt = 1) {
  return emailQueue.getJob(`${id}-${attempt}`)
}

async function discardJob(id: string) {
  const job = await queuedJob(id)
  await job?.remove()
}

test.group('Avisos de segurança - envio', (group) => {
  let mailer: ReturnType<typeof mail.fake>

  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    // NOTE: o envio pega os 50 avisos mais antigos; os que outros testes deixaram no banco
    // tomariam a vez do aviso deste
    await SecurityNotification.query().delete()
    mailer = mail.fake()
    return async () => {
      mail.restore()
      await rollback()
    }
  })

  test('envia uma vez e apaga o destinatário, mesmo com o job repetido', async ({ assert }) => {
    const { user, id } = await recordPasswordChanged()

    await deliverSecurityNotification({ notificationId: id, attempt: 1 })
    await deliverSecurityNotification({ notificationId: id, attempt: 1 })

    assert.lengthOf(mailer.messages.sent(), 1)
    mailer.messages.assertSent((message) => message.hasRecipient('to', user.email))
    const row = await reload(id)
    assert.equal(row.status, SecurityNotificationStatus.SENT)
    assert.isNull(row.payload)
    assert.isNotNull(row.finishedAt)
  })

  test('repete após 1, 5, 30, 120 e 360 minutos e então desiste, guardando o destinatário', async ({
    assert,
  }) => {
    const { id } = await recordPasswordChanged()
    mailer.send = async () => {
      throw new Error('provedor fora do ar')
    }

    for (const [index, minutes] of RETRY_MINUTES.entries()) {
      await deliverSecurityNotification({ notificationId: id, attempt: index + 1 })
      const retried = await reload(id)
      assert.equal(retried.status, SecurityNotificationStatus.PENDING)
      const wait = retried.nextAttemptAt.diffNow('minutes').minutes
      assert.closeTo(wait, minutes, minutes * 0.1 + 0.1)
    }
    await deliverSecurityNotification({ notificationId: id, attempt: 6 })

    const row = await reload(id)
    assert.equal(row.status, SecurityNotificationStatus.FAILED)
    assert.equal(row.attempts, 6)
    assert.isNotNull(row.payload)
  })

  test('nunca envia um link de redefinição vencido e apaga o link', async ({ assert }) => {
    const { id } = await recordResetLink(DateTime.now().minus({ seconds: 1 }))

    await deliverSecurityNotification({ notificationId: id, attempt: 1 })

    mailer.messages.assertNoneSent()
    const row = await reload(id)
    assert.equal(row.status, SecurityNotificationStatus.CANCELLED)
    assert.isNull(row.payload)
  })

  test('o despacho enfileira só o identificador, uma vez por tentativa', async ({ assert }) => {
    const { user, id } = await recordPasswordChanged()

    await new DispatchSecurityNotificationsService().execute()
    // A reserva venceu sem o worker rodar: o mesmo job continua na fila.
    await SecurityNotification.query()
      .where('id', id)
      .update({ reservedUntil: DateTime.now().minus({ minutes: 1 }).toSQL() })
    await new DispatchSecurityNotificationsService().execute()

    const job = await queuedJob(id)
    assert.equal(job?.name, SECURITY_NOTIFICATION_EMAIL_JOB_NAME)
    assert.equal(job?.opts.attempts, 1)
    assert.notInclude(JSON.stringify(job?.data), user.email)
    assert.isUndefined(await queuedJob(id, 2))
    await job?.remove()
  })

  test('um aviso reservado não é despachado de novo antes de a reserva vencer', async ({
    assert,
  }) => {
    const { id } = await recordPasswordChanged()

    await new DispatchSecurityNotificationsService().execute()
    await discardJob(id)
    await new DispatchSecurityNotificationsService().execute()

    assert.isUndefined(await queuedJob(id))
  })

  test('o processo que morre durante o envio não perde o aviso', async ({ assert }) => {
    const { id } = await recordPasswordChanged()
    // Estado deixado por um worker morto no meio da 1ª tentativa.
    await SecurityNotification.query()
      .where('id', id)
      .update({ attempts: 1, reservedUntil: DateTime.now().minus({ seconds: 1 }).toSQL() })

    await new DispatchSecurityNotificationsService().execute()
    const job = await queuedJob(id, 2)
    assert.isDefined(job)
    await job?.remove()
    await deliverSecurityNotification({ notificationId: id, attempt: 2 })

    assert.lengthOf(mailer.messages.sent(), 1)
    const row = await reload(id)
    assert.equal(row.status, SecurityNotificationStatus.SENT)
  })

  test('o processo que morre na última tentativa deixa o aviso como falho', async ({ assert }) => {
    const { id } = await recordPasswordChanged()
    await SecurityNotification.query()
      .where('id', id)
      .update({ attempts: 6, reservedUntil: DateTime.now().minus({ seconds: 1 }).toSQL() })

    await new DispatchSecurityNotificationsService().execute()

    const row = await reload(id)
    assert.equal(row.status, SecurityNotificationStatus.FAILED)
    assert.isUndefined(await queuedJob(id, 7))
  })

  test('security-notifications:retry recoloca só os que falharam', async ({ assert }) => {
    const { id: failed } = await recordPasswordChanged()
    const { id: waiting } = await recordPasswordChanged()
    const later = DateTime.now().plus({ hours: 2 })
    await SecurityNotification.query()
      .where('id', failed)
      .update({ status: SecurityNotificationStatus.FAILED, attempts: 6 })
    await SecurityNotification.query()
      .where('id', waiting)
      .update({ attempts: 3, nextAttemptAt: later.toSQL() })

    const command = await ace.exec('security-notifications:retry', [])

    command.assertSucceeded()
    const retried = await reload(failed)
    assert.equal(retried.status, SecurityNotificationStatus.PENDING)
    assert.equal(retried.attempts, 0)
    assert.isAtMost(retried.nextAttemptAt.toMillis(), Date.now())
    const untouched = await reload(waiting)
    assert.equal(untouched.attempts, 3)
  })

  test('a limpeza remove registros com mais de 90 dias', async ({ assert }) => {
    const { id: old } = await recordPasswordChanged()
    const { id: recent } = await recordPasswordChanged()
    const createdAt = (days: number) => DateTime.now().minus({ days }).toSQL()
    await SecurityNotification.query()
      .where('id', old)
      .update({ createdAt: createdAt(91) })
    await SecurityNotification.query()
      .where('id', recent)
      .update({ createdAt: createdAt(89) })

    await purgeSecurityNotifications()

    assert.isNull(await SecurityNotification.find(old))
    assert.isNotNull(await SecurityNotification.find(recent))
  })
})

test.group('Avisos de segurança - reserva entre processos', () => {
  test('dois despachos simultâneos nunca pegam o mesmo aviso', async ({ assert, cleanup }) => {
    // Fora de transação de teste: cada despacho usa a própria conexão.
    const created = await settleAll(Array.from({ length: 6 }, () => recordPasswordChanged()))
    const ids = created.map(({ id }) => id)
    // Primeiros da fila: avisos deixados por outros testes não ocupam o lote deles
    const nextAttemptAt = DateTime.now().minus({ years: 1 }).toSQL()
    await SecurityNotification.query().whereIn('id', ids).update({ nextAttemptAt })
    cleanup(async () => {
      await SecurityNotification.query().whereIn('id', ids).delete()
      for (const { user, id } of created) {
        await user.delete()
        await discardJob(id)
      }
    })

    const reserved = await settleAll([
      new DispatchSecurityNotificationsService().execute(),
      new DispatchSecurityNotificationsService().execute(),
    ])

    const mine = reserved.flat().filter((id) => ids.includes(id))
    assert.sameMembers(mine, ids)
  })
})
