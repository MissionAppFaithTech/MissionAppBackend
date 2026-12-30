import SecurityNotification from '#models/security_notification'
import { sessionEngine } from '#services/auth/session/session_engine'
import { ServiceMeasures } from '#services/shared/service_measures'
import { ServiceMonitor } from '#services/shared/service_monitor'
import { createTestUser } from '#tests/functional/auth/helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'

type Entry = Record<string, unknown> & { event: string }

test.group('Medidas do serviço (ADR-0051)', (group) => {
  const entries: Entry[] = []
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    entries.length = 0
    const original = { error: logger.error, info: logger.info }
    const keep = ((entry: Entry) => void entries.push(entry)) as never
    Object.assign(logger, { error: keep, info: keep })
    return () => void Object.assign(logger, original)
  })

  const measured = () => entries.find(({ event }) => event === 'service_measures')!

  test('conta sessões e o atraso dos e-mails, sem dados de ninguém', async ({ client, assert }) => {
    await SecurityNotification.query().delete()
    const { user, password } = await createTestUser()
    const measures = new ServiceMeasures(new ServiceMonitor({}))
    await measures.report()
    assert.equal(measured().emailDelaySeconds, 0)

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })
    login.assertStatus(200)
    const forgot = await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })
    forgot.assertStatus(200)
    await SecurityNotification.query().update({
      nextAttemptAt: db.raw(`clock_timestamp() - interval '90 seconds'`),
    })
    entries.length = 0
    await measures.report()

    const { sessions, lockedAccounts, emailDelaySeconds } = measured()
    assert.isAtLeast(sessions as number, 1)
    assert.isNumber(lockedAccounts)
    assert.closeTo(emailDelaySeconds as number, 90, 5)
    assert.notInclude(JSON.stringify(entries), user.id)
    assert.notInclude(JSON.stringify(entries), user.email)
  })

  test('avisa o bloqueio que o banco não confirmou de uma medida para a outra', async ({
    assert,
  }) => {
    const { writer } = await sessionEngine()
    const holding = (...incidentIds: string[]) =>
      Object.defineProperty(writer, 'holds', {
        configurable: true,
        value: async () => incidentIds.map((incidentId) => ({ incidentId, userId: 'alguém' })),
      })
    const alerts = () => entries.filter(({ alert }) => alert)
    const measures = new ServiceMeasures(new ServiceMonitor({}))
    try {
      holding('um')
      await measures.report()
      holding('outro')
      await measures.report()
      assert.isEmpty(alerts())

      await measures.report()
      assert.lengthOf(alerts(), 1)
      assert.include(alerts()[0], { event: 'account_lock_unconfirmed', accounts: 1 })
    } finally {
      Reflect.deleteProperty(writer, 'holds')
    }
  })

  test('sem o escritor, o que ele saberia sai como desconhecido', async ({ assert }) => {
    const { writer } = await sessionEngine()
    const fail = async () => {
      throw new Error('fora do ar')
    }
    Object.defineProperty(writer, 'size', { configurable: true, value: fail })
    Object.defineProperty(writer, 'holds', { configurable: true, value: fail })
    try {
      await new ServiceMeasures(new ServiceMonitor({})).report()
      assert.isNull(measured().sessions)
      assert.isNull(measured().lockedAccounts)
      assert.isNumber(measured().emailDelaySeconds)
    } finally {
      Reflect.deleteProperty(writer, 'size')
      Reflect.deleteProperty(writer, 'holds')
    }
  })
})
