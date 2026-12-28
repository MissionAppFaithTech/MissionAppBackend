import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { purgeCredentialAttempts } from '#jobs/auth/purge_credential_attempts_job'
import AuthLoginAttempt from '#models/auth_login_attempt'
import AuthReauthAttempt from '#models/auth_reauth_attempt'
import MissionaryAgency from '#models/missionary_agency'
import RefreshToken from '#models/refresh_token'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordResetService } from '#services/auth/password_reset_service'
import { ChangePasswordService } from '#services/user/change_password_service'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { createMissionaryTestUser, uniqueClientIp } from '#tests/functional/missionary/helpers'
import { allowBurst, withWindowLimit } from '#tests/functional/rate_limit/helpers'
import { findSecurityNotification } from '#tests/helpers/security_notification_helper'
import { settleAll } from '#utils/settle_all'
import hash from '@adonisjs/core/services/hash'
import router from '@adonisjs/core/services/router'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

type ErrorBody = { code: string; meta?: { retryAfterSeconds?: number } }

const urlOf = (route: string) => router.builder().make(route)!

const login = (client: ApiClient, email: string, password: string) =>
  client
    .post(urlOf('v1.auth.access_tokens.store'))
    .header('X-Forwarded-For', uniqueClientIp())
    .json({ login: email, password })

/** As quatro ações que pedem a senha atual e dividem o mesmo limite. */
const sensitiveActions = (client: ApiClient, token: string, currentPassword: string) => {
  const newPassword = randomPassword()
  return [
    () =>
      client
        .patch(urlOf('v1.account_password.update'))
        .bearerToken(token)
        .json({ currentPassword, newPassword, newPasswordConfirmation: newPassword }),
    () =>
      client
        .patch(urlOf('v1.account_email.update'))
        .bearerToken(token)
        .json({ currentPassword, email: `novo_${randomPassword().toLowerCase()}@example.com` }),
    () => client.delete(urlOf('v1.account.destroy')).bearerToken(token).json({ currentPassword }),
    () =>
      client
        .patch(urlOf('v1.missionary.donation_settings.update'))
        .bearerToken(token)
        .json({ revision: 0, currentPassword, pix: { keyType: 'EMAIL', key: 'pix@missao.org' } }),
  ]
}

/** Quantas senhas são de fato conferidas durante `fn`. */
async function countVerifications(fn: () => Promise<void>): Promise<number> {
  const argon = hash.use('argon')
  const original = argon.verify.bind(argon)
  let count = 0
  argon.verify = (...args) => {
    count += 1
    return original(...args)
  }
  try {
    await fn()
    return count
  } finally {
    argon.verify = original
  }
}

/** Dragonfly fora do ar na hora de encerrar as sessões. */
function failRevocation(): () => void {
  const original = AuthRevocationService.prototype.bumpAuthVersion
  AuthRevocationService.prototype.bumpAuthVersion = async () => {
    throw new Error('Dragonfly fora do ar')
  }
  return () => {
    AuthRevocationService.prototype.bumpAuthVersion = original
  }
}

// NOTE: sem transação global: ela prende uma única conexão e serializaria os
// pedidos, escondendo as corridas. O grupo apaga o que cria.
test.group('Credenciais - tentativas e mudanças de identidade (ADR-0048)', (group) => {
  const userIds: string[] = []
  const agencyIds: string[] = []

  group.each.setup(() => allowBurst('login_ip'))
  group.each.teardown(async () => {
    const ids = userIds.splice(0)
    await UserActionAudit.query().whereIn('targetId', ids).delete()
    await User.query().whereIn('id', ids).delete()
    await MissionaryAgency.query().whereIn('id', agencyIds.splice(0)).delete()
  })

  async function createUser() {
    const created = await createTestUser()
    userIds.push(created.user.id)
    return created
  }

  async function createMissionary() {
    const created = await createMissionaryTestUser()
    userIds.push(created.user.id)
    if (created.agency.userId) userIds.push(created.agency.userId)
    agencyIds.push(created.agency.id)
    return created
  }

  test('20 confirmações erradas ao mesmo tempo, em rotas diferentes, conferem no máximo 5', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createMissionary()
    const token = await loginAs(client, user, password)
    const actions = sensitiveActions(client, token, randomPassword())
    let responses: ApiResponse[] = []

    const verified = await countVerifications(() =>
      withWindowLimit('password_confirmation_session', 1000, async () => {
        responses = await settleAll(
          Array.from({ length: 20 }, async (_, index) => actions[index % actions.length]())
        )
      })
    )

    assert.equal(verified, 5)
    const statuses = responses.map((response) => response.status())
    assert.lengthOf(
      statuses.filter((status) => status === 422),
      5
    )
    const refused = responses.filter((response) => response.status() === 429)
    assert.lengthOf(refused, 15)
    for (const response of refused) {
      assert.equal((response.body() as ErrorBody).code, 'E_TOO_MANY_REQUESTS')
      assert.isAbove(Number(response.header('retry-after')), 14 * 60)
    }
  })

  test('o limite vale até para a senha certa, mas não impede entrar nem sair', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createUser()
    const session = await login(client, user.email, password)
    const { accessToken, refreshToken } = (
      session.body() as { data: { accessToken: string; refreshToken: string } }
    ).data
    const [wrongChange] = sensitiveActions(client, accessToken, randomPassword())
    for (let i = 0; i < 5; i++) {
      const wrong = await wrongChange()
      wrong.assertStatus(422)
    }

    const [rightChange] = sensitiveActions(client, accessToken, password)
    const limited = await rightChange()
    limited.assertStatus(429)

    const other = await login(client, user.email, password)
    other.assertStatus(200)
    const logout = await client
      .delete(urlOf('v1.auth.access_tokens.destroy'))
      .bearerToken(accessToken)
      .json({ refreshToken })
    logout.assertStatus(200)

    // Passados os 15 minutos, a conta volta a poder confirmar
    await AuthReauthAttempt.query()
      .where('userId', user.id)
      .update({ createdAt: DateTime.now().minus({ minutes: 16 }).toSQL() })
    const { accessToken: fresh } = (other.body() as { data: { accessToken: string } }).data
    const [later] = sensitiveActions(client, fresh, password)
    const allowed = await later()
    allowed.assertStatus(200)
    const changed = await reload(user)
    assert.isFalse(await hash.use('argon').verify(changed.passwordHash, password))
  })

  test('acertar a senha não gasta o limite nem apaga os erros anteriores', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createMissionary()
    const token = await loginAs(client, user, password)
    const donation = (currentPassword: string, key: string, revision = 0) =>
      client
        .patch(urlOf('v1.missionary.donation_settings.update'))
        .bearerToken(token)
        .json({ revision, currentPassword, pix: { keyType: 'EMAIL', key } })
    for (let i = 0; i < 4; i++) await donation(randomPassword(), 'errada@missao.org')

    for (let i = 0; i < 3; i++) {
      const right = await donation(password, `pix${i}@missao.org`, i)
      right.assertStatus(200)
    }
    const fifth = await donation(randomPassword(), 'errada@missao.org', 3)
    fifth.assertStatus(422)
    const sixth = await donation(password, 'certa@missao.org', 3)
    sixth.assertStatus(429)

    const failed = await AuthReauthAttempt.query()
      .where('userId', user.id)
      .where('status', CredentialAttemptStatus.FAILED)
    assert.lengthOf(failed, 5)
  })

  test('logins errados simultâneos são todos contados e bloqueiam a conta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createUser()

    await withWindowLimit('login_email', 1000, async () => {
      const responses = await settleAll(
        Array.from({ length: 12 }, async () => login(client, user.email, randomPassword()))
      )
      const statuses = responses.map((response) => response.status())
      assert.lengthOf(
        statuses.filter((status) => status === 400),
        5,
        `as cinco primeiras contam: ${statuses}`
      )
      assert.lengthOf(
        statuses.filter((status) => status === 423),
        7
      )
      const right = await login(client, user.email, password)
      right.assertStatus(423)
    })

    const locked = await reload(user)
    assert.equal(locked.lockCount, 1)
    assert.isNotNull(locked.lockedAt)
  })

  test('uma troca de senha cancela o login que estava no meio', async ({ assert }) => {
    const { user, password } = await createUser()
    const attempts = new LoginAttemptService()
    const reserved = await attempts.reserve(user.email)
    if (reserved.kind !== 'reserved') throw new Error(`reserva esperada: ${reserved.kind}`)

    await new ChangePasswordService().execute(
      user,
      { currentPassword: password, newPassword: randomPassword() },
      { ipAddress: null }
    )
    let opened = false
    const outcome = await attempts.finish(reserved.reservation, true, async () => {
      opened = true
    })

    assert.equal(outcome.kind, 'cancelled')
    assert.isFalse(opened)
    const attempt = await AuthLoginAttempt.findOrFail(reserved.reservation.attemptId)
    assert.equal(attempt.status, CredentialAttemptStatus.CANCELLED)
  })

  test('uma reserva de login serve uma vez só e vence em 30 segundos', async ({ assert }) => {
    const { user } = await createUser()
    const attempts = new LoginAttemptService()
    const reserve = async () => {
      const reserved = await attempts.reserve(user.email)
      if (reserved.kind !== 'reserved') throw new Error(`reserva esperada: ${reserved.kind}`)
      return reserved.reservation
    }

    const once = await reserve()
    const first = await attempts.finish(once, true, async () => 'sessão')
    const again = await attempts.finish(once, true, async () => 'sessão')
    assert.equal(first.kind, 'signed_in')
    assert.equal(again.kind, 'cancelled')

    const late = await reserve()
    await AuthLoginAttempt.query()
      .where('id', late.attemptId)
      .update({ expiresAt: DateTime.now().minus({ seconds: 1 }).toSQL() })
    const expired = await attempts.finish(late, true, async () => 'sessão')
    assert.equal(expired.kind, 'expired')
  })

  test('dois usos simultâneos do mesmo link de redefinição dão um só sucesso', async ({
    client,
    assert,
  }) => {
    const { user } = await createUser()
    await new PasswordResetService().requestReset(user.email)
    const reset = await findSecurityNotification(
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      (data) => data.email === user.email
    )
    const token = new URL(reset!.data.resetUrl).searchParams.get('token')
    const passwords = [randomPassword(), randomPassword()]

    const responses = await settleAll(
      passwords.map(async (newPassword) =>
        client
          .patch(urlOf('v1.auth.reset_password.update'))
          .json({ token, newPassword, newPasswordConfirmation: newPassword })
      )
    )

    const statuses = responses.map((response) => response.status())
    assert.sameMembers(statuses, [200, 401])
    const winner = passwords[statuses.indexOf(200)]
    const entered = await login(client, user.email, winner)
    entered.assertStatus(200)
    const audits = await UserActionAudit.query().where('targetId', user.id)
    assert.deepEqual(
      audits.map((audit) => audit.actionType),
      [SystemAction.PASSWORD_RESET]
    )
  })

  test('trocar o e-mail encerra as sessões e anula o link de redefinição já enviado', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createUser()
    await new PasswordResetService().requestReset(user.email)
    const reset = await findSecurityNotification(
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      (data) => data.email === user.email
    )
    const sessions = [
      await login(client, user.email, password),
      await login(client, user.email, password),
    ]
    const tokens = sessions.map(
      (response) =>
        (response.body() as { data: { accessToken: string; refreshToken: string } }).data
    )
    const email = `trocado_${Date.now()}@example.com`

    const changed = await client
      .patch(urlOf('v1.account_email.update'))
      .bearerToken(tokens[0].accessToken)
      .json({ currentPassword: password, email })
    changed.assertStatus(200)

    for (const { accessToken, refreshToken } of tokens) {
      const profile = await client.get(urlOf('v1.profile.show')).bearerToken(accessToken)
      profile.assertStatus(401)
      const refresh = await client
        .post(urlOf('v1.auth.refresh_tokens.store'))
        .json({ refreshToken })
      assert.notEqual(refresh.status(), 200)
    }
    const newPassword = randomPassword()
    const oldLink = await client.patch(urlOf('v1.auth.reset_password.update')).json({
      token: new URL(reset!.data.resetUrl).searchParams.get('token'),
      newPassword,
      newPasswordConfirmation: newPassword,
    })
    oldLink.assertStatus(401)
    const entered = await login(client, email, password)
    entered.assertStatus(200)
    const audits = await UserActionAudit.query().where('targetId', user.id)
    assert.deepEqual(
      audits.map((audit) => audit.actionType),
      [SystemAction.EMAIL_CHANGED]
    )
    assert.notInclude(JSON.stringify(audits), email)
  })

  test('sem conseguir encerrar as sessões, nenhuma mudança de identidade é salva', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createMissionary()
    const token = await loginAs(client, user, password)
    const before = await reload(user)
    cleanup(failRevocation())

    const [changePassword, changeEmail, closeAccount] = sensitiveActions(client, token, password)
    for (const action of [changePassword, changeEmail, closeAccount]) {
      const response = await action()
      response.assertStatus(500)
    }

    const after = await reload(user)
    assert.equal(after.passwordHash, before.passwordHash)
    assert.equal(after.email, before.email)
    assert.isNull(after.deletedAt)
    assert.isEmpty(await UserActionAudit.query().where('targetId', user.id))
    assert.lengthOf(await RefreshToken.query().where('userId', user.id).whereNull('revokedAt'), 1)
  })

  test('a limpeza remove só as tentativas com mais de um dia', async ({ assert }) => {
    const { user } = await createUser()
    const pending = { userId: user.id, status: CredentialAttemptStatus.PENDING }
    const expiresAt = DateTime.now()
    const oldLogin = await AuthLoginAttempt.create({ ...pending, expiresAt })
    const oldReauth = await AuthReauthAttempt.create(pending)
    const old = { createdAt: DateTime.now().minus({ hours: 25 }).toSQL() }
    await AuthLoginAttempt.query().where('id', oldLogin.id).update(old)
    await AuthReauthAttempt.query().where('id', oldReauth.id).update(old)
    const recent = await AuthReauthAttempt.create(pending)

    assert.isAtLeast(await purgeCredentialAttempts(), 2)

    assert.isEmpty(await AuthLoginAttempt.query().where('userId', user.id))
    const left = await AuthReauthAttempt.query().where('userId', user.id)
    assert.deepEqual(
      left.map(({ id }) => id),
      [recent.id]
    )
  })

  function reload(user: User): Promise<User> {
    return User.findOrFail(user.id)
  }
})
