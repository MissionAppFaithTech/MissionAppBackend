import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import AuthSession from '#models/auth_session'
import type User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import {
  failSessionRemoval,
  newBrowserBinding,
  refreshAs,
  refreshBody,
  siteHeaders,
} from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { BROWSER_BINDING_HEADER, SESSION_CONTEXT_HEADER } from '#utils/browser_binding'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'

type ErrorBody = { code: string }

const urlOf = (name: string) => router.builder().make(name)!
const codeOf = (response: { body(): unknown }) => (response.body() as ErrorBody).code

async function signIn(client: ApiClient, user: User, password: string, binding?: string) {
  const request = client.post(urlOf('v1.auth.access_tokens.store'))
  if (binding) request.header(BROWSER_BINDING_HEADER, binding)
  const response = await request.json({ login: user.email, password })
  response.assertStatus(200)
  return (response.body() as { data: IssuedSession }).data
}

const profile = (client: ApiClient, accessToken: string) =>
  client.get(urlOf('v1.profile.show')).bearerToken(accessToken)

test.group('Sessões - rotas (ADR-0049)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('o login devolve o par e tudo que o site precisa para guardá-lo', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()

    const { accessToken, refreshToken, session } = await signIn(client, user, password)

    assert.lengthOf(accessToken.split('.'), 3)
    assert.match(refreshToken, /^[\w-]{43}$/)
    assert.equal(session.sub, user.id)
    assert.equal(session.role, 'SUPPORTER')
    assert.equal(session.generation, 0)
    assert.equal(session.accessExpiresAt - session.loginAt, 90 * 60)
    assert.equal(session.idleExpiresAt - session.loginAt, 7 * 86_400)
    assert.equal(session.absoluteExpiresAt - session.loginAt, 90 * 86_400)
  })

  test('o cadastro de apoiador já abre a sessão', async ({ client, assert }) => {
    const password = randomPassword()
    const response = await client.post(urlOf('v1.account.store')).json({
      fullName: 'Ana Souza',
      username: `ana_${Date.now()}`,
      email: `ana_${Date.now()}@example.com`,
      phoneNumber: '+5511912345678',
      gender: 'FEMALE',
      password,
      passwordConfirmation: password,
    })

    response.assertStatus(201)
    const issued = (response.body() as { data: IssuedSession }).data
    const own = await profile(client, issued.accessToken)
    own.assertStatus(200)
    assert.equal(issued.session.role, 'SUPPORTER')
  })

  test('renovar troca o par, mantém a sessão e o acesso antigo segue até vencer', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const issued = await signIn(client, user, password)

    const response = await refreshAs(client, issued)

    response.assertStatus(200)
    const renewed = (response.body() as { data: IssuedSession }).data
    assert.notEqual(renewed.refreshToken, issued.refreshToken)
    assert.equal(renewed.session.generation, 1)
    for (const field of ['sub', 'fid', 'contextId', 'loginAt', 'absoluteExpiresAt'] as const) {
      assert.equal(renewed.session[field], issued.session[field])
    }
    for (const { accessToken } of [issued, renewed]) {
      const own = await profile(client, accessToken)
      own.assertStatus(200)
    }
  })

  test('renovar e sair são rotas só do servidor do site', async ({ client }) => {
    const { user, password } = await createTestUser()
    const issued = await signIn(client, user, password)

    const refresh = await client
      .post(urlOf('v1.auth.refresh_tokens.store'))
      .header(SESSION_CONTEXT_HEADER, issued.session.contextId)
      .json(refreshBody(issued))
    const logout = await client
      .delete(urlOf('v1.auth.access_tokens.destroy'))
      .header(SESSION_CONTEXT_HEADER, issued.session.contextId)
      .json({ fid: issued.session.fid })

    refresh.assertStatus(403)
    logout.assertStatus(403)
    const own = await profile(client, issued.accessToken)
    own.assertStatus(200)
  })

  test('um segredo já usado encerra todas as sessões da conta', async ({ client, assert }) => {
    const { user, password } = await createTestUser()
    const [stolen, other] = [
      await signIn(client, user, password),
      await signIn(client, user, password),
    ]
    const first = await refreshAs(client, stolen)
    first.assertStatus(200)

    const reused = await refreshAs(client, stolen)

    reused.assertStatus(401)
    assert.equal(codeOf(reused), 'E_REFRESH_REUSED')
    for (const { accessToken } of [stolen, other, (first.body() as { data: IssuedSession }).data]) {
      const denied = await profile(client, accessToken)
      denied.assertStatus(401)
      assert.equal(codeOf(denied), 'E_SESSION_ENDED')
    }
    // Entrar de novo funciona na hora
    const again = await signIn(client, user, password)
    const own = await profile(client, again.accessToken)
    own.assertStatus(200)
  })

  test('uma sessão de outra época do escritor não renova nem bloqueia a conta', async ({
    client,
  }) => {
    const { user, password } = await createTestUser()
    const issued = await signIn(client, user, password)

    const response = await client
      .post(urlOf('v1.auth.refresh_tokens.store'))
      .headers(siteHeaders(issued))
      .json({ ...refreshBody(issued), writerEpoch: 'epoca-passada' })

    response.assertStatus(401)
    response.assertBodyContains({ code: 'E_SESSION_ENDED' })
    const own = await profile(client, issued.accessToken)
    own.assertStatus(200)
  })

  test('sair encerra só esta sessão, mesmo com o acesso já inútil, e pode se repetir', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const [here, elsewhere] = [
      await signIn(client, user, password),
      await signIn(client, user, password),
    ]
    const logout = () =>
      client
        .delete(urlOf('v1.auth.access_tokens.destroy'))
        .headers(siteHeaders(here))
        .json({ fid: here.session.fid })

    const [first, second] = [await logout(), await logout()]

    first.assertStatus(204)
    second.assertStatus(204)
    const denied = await profile(client, here.accessToken)
    denied.assertStatus(401)
    const refresh = await refreshAs(client, here)
    refresh.assertStatus(401)
    assert.equal(codeOf(refresh), 'E_SESSION_ENDED')
    const other = await profile(client, elsewhere.accessToken)
    other.assertStatus(200)
    const session = await AuthSession.findOrFail(here.session.fid)
    assert.equal(session.revocationReason, SessionRevocationReason.LOGOUT)
  })

  test('outro navegador não encerra a sessão, nem descobre se ela existe', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const issued = await signIn(client, user, password)
    const attempt = (fid: string) =>
      client
        .delete(urlOf('v1.auth.access_tokens.destroy'))
        .headers(siteHeaders(issued, newBrowserBinding()))
        .json({ fid })

    const [known, unknown] = [await attempt(issued.session.fid), await attempt(uuidv7())]

    known.assertStatus(401)
    assert.deepEqual(known.body(), unknown.body())
    const own = await profile(client, issued.accessToken)
    own.assertStatus(200)
  })

  test('encerrar todas inclui a sessão que pediu e fica na auditoria', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const sessions = [await signIn(client, user, password), await signIn(client, user, password)]

    const response = await client
      .delete(urlOf('v1.auth.all_sessions.destroy'))
      .bearerToken(sessions[0].accessToken)

    response.assertStatus(204)
    for (const { accessToken } of sessions) {
      const denied = await profile(client, accessToken)
      denied.assertStatus(401)
    }
    const audits = await UserActionAudit.query()
      .where('targetId', user.id)
      .where('actionType', SystemAction.ALL_SESSIONS_ENDED)
    assert.lengthOf(audits, 1)
  })

  test('sem o escritor, sair e encerrar todas respondem 503 e nada muda', async ({
    client,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const issued = await signIn(client, user, password)
    cleanup(await failSessionRemoval())

    const logout = await client
      .delete(urlOf('v1.auth.access_tokens.destroy'))
      .headers(siteHeaders(issued))
      .json({ fid: issued.session.fid })
    const all = await client
      .delete(urlOf('v1.auth.all_sessions.destroy'))
      .bearerToken(issued.accessToken)

    logout.assertStatus(503)
    all.assertStatus(503)
    const own = await profile(client, issued.accessToken)
    own.assertStatus(200)
  })

  test('GET /auth/session confirma a sessão sem devolver nenhum token', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const issued = await signIn(client, user, password)

    const response = await client.get(urlOf('v1.auth.session.show')).bearerToken(issued.accessToken)

    response.assertStatus(200)
    assert.deepEqual(response.body(), {
      data: {
        session: {
          sub: user.id,
          contextId: issued.session.contextId,
          role: 'MISSIONARY',
          accessExpiresAt: issued.session.accessExpiresAt,
        },
      },
    })
    assert.equal(response.header('cache-control'), 'private, no-store')
  })

  test('as rotas da lista de sessões não existem mais', async ({ client }) => {
    const { user, password } = await createTestUser()
    const { accessToken, session } = await signIn(client, user, password)

    const list = await client.get('/api/v1/auth/sessions').bearerToken(accessToken)
    const one = await client.delete(`/api/v1/auth/sessions/${session.fid}`).bearerToken(accessToken)

    list.assertStatus(404)
    one.assertStatus(404)
  })
})
