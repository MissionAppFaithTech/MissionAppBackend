import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import SecurityNotification from '#models/security_notification'
import { createTestUser } from '#tests/functional/auth/helpers'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { findSecurityNotification } from '#tests/helpers/security_notification_helper'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'

/**
 * O envio roda em um worker separado: aqui só conferimos o aviso gravado junto
 * com o token. Cobertura do envio: `tests/functional/security_notification`.
 */
async function findResetNotification(email: string) {
  return findSecurityNotification(
    SecurityNotificationType.PASSWORD_RESET_REQUESTED,
    (data) => data.email === email
  )
}

test.group('Auth - esqueci minha senha', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
    }
  })

  test('grava o email de redefinição para email cadastrado', async ({ client, assert }) => {
    const { user } = await createTestUser()

    const response = await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })

    response.assertStatus(200)

    assert.isNotNull(await findResetNotification(user.email))
  })

  test('responde 200 mesmo para email não cadastrado — evita user enumeration', async ({
    client,
    assert,
  }) => {
    const response = await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: 'ninguem-cadastrado@example.com' })

    response.assertStatus(200)

    assert.isNull(await findResetNotification('ninguem-cadastrado@example.com'))
  })

  test('um novo pedido cancela o link que ainda não foi enviado', async ({ client, assert }) => {
    const { user } = await createTestUser()
    const ask = () =>
      client.post(router.builder().make('v1.auth.forgot_password.store')!).json({
        login: user.email,
      })

    await ask()
    const first = await findResetNotification(user.email)
    await ask()
    const second = await findResetNotification(user.email)

    assert.notEqual(second?.data.resetUrl, first?.data.resetUrl)
    const replaced = await SecurityNotification.findOrFail(first!.notification.id)
    assert.equal(replaced.status, SecurityNotificationStatus.CANCELLED)
    assert.isNull(replaced.payload)
  })

  test('rejeita login em formato inválido', async ({ client }) => {
    const response = await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: 'nao-e-um-email' })

    response.assertStatus(422)
  })
})
