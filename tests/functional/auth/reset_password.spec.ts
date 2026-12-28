import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { findSecurityNotification } from '#tests/helpers/security_notification_helper'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

type TokensBody = { data: { accessToken: string } }

function extractResetToken(resetUrl: string): string {
  const match = resetUrl.match(/token=([a-f0-9]+)/)
  if (!match) throw new Error('reset token não encontrado na resetUrl do aviso')
  return match[1]!
}

/**
 * O envio do email roda em worker separado — aqui pegamos o token direto do
 * aviso que o request gravou (mesma `resetUrl` que iria pro corpo do email).
 */
async function tokenFromNotification(email: string): Promise<string> {
  const match = await findSecurityNotification(
    SecurityNotificationType.PASSWORD_RESET_REQUESTED,
    (data) => data.email === email
  )
  if (!match) throw new Error('nenhum aviso de redefinição de senha para esse email')
  return extractResetToken(match.data.resetUrl)
}

const NEW_PASSWORD = randomPassword()

test.group('Auth - redefinir senha', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
    }
  })

  test('redefine a senha com token válido, revoga sessões e permite login com a senha nova', async ({
    client,
  }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })
    const accessToken = (login.body() as TokensBody).data.accessToken

    await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })

    const token = await tokenFromNotification(user.email)

    const reset = await client
      .patch(router.builder().make('v1.auth.reset_password.update')!)
      .json({ token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD })

    reset.assertStatus(200)

    // NOTE: sessão anterior revogada — auth_version incrementada pelo reset
    const reuse = await client
      .get(router.builder().make('v1.profile.show')!)
      .header('Authorization', `Bearer ${accessToken}`)
    reuse.assertStatus(401)

    const newLogin = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password: NEW_PASSWORD })
    newLogin.assertStatus(200)
  })

  test('rejeita token inexistente', async ({ client }) => {
    const response = await client
      .patch(router.builder().make('v1.auth.reset_password.update')!)
      .json({
        token: 'token-que-nunca-existiu',
        newPassword: NEW_PASSWORD,
        newPasswordConfirmation: NEW_PASSWORD,
      })

    response.assertStatus(401)
  })

  test('rejeita token expirado', async ({ client }) => {
    const { user } = await createTestUser()

    await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })

    const token = await tokenFromNotification(user.email)

    await user.refresh()
    user.recoveryPasswordTokenExpiresAt = DateTime.now().minus({ minutes: 1 })
    await user.save()

    const response = await client
      .patch(router.builder().make('v1.auth.reset_password.update')!)
      .json({ token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD })

    response.assertStatus(401)
  })
})
