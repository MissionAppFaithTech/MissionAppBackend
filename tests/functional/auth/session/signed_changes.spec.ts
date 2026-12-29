import FinancialConfig from '#models/financial_config'
import Missionary from '#models/missionary'
import Post from '#models/post'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import { randomPassword } from '#tests/functional/auth/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { browserKeyFor, sealForm } from '#tests/helpers/browser_helper'
import { declaredRoutes } from '#tests/helpers/route_rules_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { BROWSER_KEY_HEADER, SESSION_CONTEXT_HEADER } from '#utils/browser_binding'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import { test } from '@japa/runner'

const PIX = { keyType: 'EMAIL', key: 'pix@missao.org' }
const NEW_PASSWORD = randomPassword()

/** Cada mudança que só o navegador da sessão pode pedir, com um formulário válido. */
const CHANGES = {
  'v1.account_email.update': (password: string) => ({
    email: 'novo@missao.org',
    currentPassword: password,
  }),
  'v1.account_password.update': (password: string) => ({
    currentPassword: password,
    newPassword: NEW_PASSWORD,
    newPasswordConfirmation: NEW_PASSWORD,
  }),
  'v1.account.destroy': (password: string) => ({ currentPassword: password }),
  'v1.missionary.donation_settings.update': (password: string) => ({
    revision: 0,
    currentPassword: password,
    pix: PIX,
  }),
}
type Change = keyof typeof CHANGES
const NAMES = Object.keys(CHANGES) as Change[]

const routeNamed = (name: string) => declaredRoutes().find((route) => route.name === name)!
const codeOf = (response: ApiResponse) => (response.body() as { code?: string }).code

async function signIn(client: ApiClient) {
  const { user, password } = await createActiveMissionary()
  const response = await client
    .post(router.builder().make('v1.auth.access_tokens.store')!)
    .json({ login: user.email, password })
  const { accessToken, session } = (response.body() as { data: IssuedSession }).data
  const missionary = await Missionary.findByOrFail('userId', user.id)
  const { email, passwordHash } = user
  const state = async () => {
    await user.refresh()
    const config = await FinancialConfig.findBy('missionaryId', missionary.id)
    return {
      sameEmail: user.email === email,
      sameHash: user.passwordHash === passwordHash,
      pix: config?.pixKey,
    }
  }
  return { user, password, accessToken, contextId: session.contextId, state }
}
const UNTOUCHED = { sameEmail: true, sameHash: true, pix: undefined }

const send = (client: ApiClient, name: Change, accessToken: string) => {
  const { methods, pattern } = routeNamed(name)
  return client[methods[0].toLowerCase() as 'patch'](pattern).bearerToken(accessToken)
}

test.group('Mudanças sensíveis assinadas (ADR-0050)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('senha, e-mail, dados de doação e encerramento só valem assinados e presos à sessão', ({
    assert,
  }) => {
    for (const name of [...NAMES, 'v1.missionary.admin.donation_settings.update']) {
      const { policies, envelope } = routeNamed(name)
      assert.deepEqual(policies, ['signedWrite'], name)
      assert.equal(envelope?.boundTo, 'session', name)
    }
  })

  test('toda gravação é assinada; só curtir, seguir e aprovar cadastros ficam de fora', ({
    assert,
  }) => {
    const unsigned = declaredRoutes().filter(({ policies }) => policies.includes('strictWrite'))
    assert.sameMembers(
      unsigned.map(({ name }) => name),
      [
        // Continuam funcionando com o Dragonfly principal fora do ar
        'v1.post_likes.store',
        'v1.post_likes.destroy',
        'v1.user_follows.store',
        'v1.user_follows.destroy',
        // Passa a ser assinada junto com a confirmação por senha do administrador
        'v1.admin.missionary_approvals.store',
      ]
    )
  })

  test('todo formulário cifrado de quem já entrou fica preso à sessão', ({ assert }) => {
    const loose = declaredRoutes().filter(
      ({ policies, envelope }) =>
        policies.includes('signedWrite') && envelope && envelope.boundTo !== 'session'
    )
    assert.deepEqual(
      loose.map(({ name }) => name),
      []
    )
  })

  test('com os cookies copiados, sem a chave do navegador, nada muda: {$self}')
    .with(NAMES)
    .run(async ({ client, assert }, name) => {
      const { password, accessToken, user, state } = await signIn(client)
      const forged: Record<string, string>[] = [
        { [BFF_SECRET_HEADER]: '' },
        { [BROWSER_KEY_HEADER]: '' },
        { [BROWSER_KEY_HEADER]: browserKeyFor('outro navegador') },
      ]
      for (const headers of forged) {
        const response = await send(client, name, accessToken)
          .headers(headers)
          .json(CHANGES[name](password))
        response.assertStatus(403)
        assert.equal(codeOf(response), 'E_UNSIGNED_REQUEST')
      }
      assert.deepEqual(await state(), UNTOUCHED)
      assert.equal(user.loginAttempts, 0, 'a senha nem foi conferida')
    })

  test('com os cookies copiados ninguém publica nem muda o perfil de outra pessoa', async ({
    client,
    assert,
  }) => {
    const { user, accessToken } = await signIn(client)
    const missionary = await Missionary.findByOrFail('userId', user.id)
    const stolen = { [BROWSER_KEY_HEADER]: browserKeyFor('outro navegador') }
    const attempts = [
      client.post('/api/v1/posts').json({ content: 'Doe para outro Pix' }),
      client.patch('/api/v1/missionaries/about').json({ aboutMe: 'Doe para outro Pix' }),
      client.patch('/api/v1/account/profile').json({ biography: 'Doe para outro Pix' }),
    ]

    for (const attempt of attempts) {
      const response = await attempt.bearerToken(accessToken).headers(stolen)
      response.assertStatus(403)
      assert.equal(codeOf(response), 'E_UNSIGNED_REQUEST')
    }
    assert.isNull(await Post.findBy('missionaryId', missionary.id))
    const { aboutMe } = missionary
    await missionary.refresh()
    assert.equal(missionary.aboutMe, aboutMe)

    const own = await client
      .post('/api/v1/posts')
      .bearerToken(accessToken)
      .json({ content: 'Notícias do campo' })
    own.assertStatus(200)
  })

  test('um formulário cifrado em outra sessão é recusado: {$self}')
    .with(NAMES)
    .run(async ({ client, assert }, name) => {
      const { password, accessToken, contextId, state } = await signIn(client)
      const captured = await signIn(client)
      const { purpose } = routeNamed(name).envelope!
      const seal = async (boundTo?: string) =>
        sealForm(await getSecurityEnvelopeService().publicKeyDescriptor(), {
          purpose,
          boundTo,
          data: CHANGES[name](password),
        })

      for (const boundTo of [captured.contextId, undefined]) {
        const response = await send(client, name, accessToken)
          .header(SESSION_CONTEXT_HEADER, contextId)
          .json({ encryptedEnvelope: await seal(boundTo) })
        response.assertStatus(422)
        assert.equal(codeOf(response), 'E_INVALID_ENCRYPTED_ENVELOPE')
      }
      assert.deepEqual(await state(), UNTOUCHED)

      const own = await send(client, name, accessToken).json({
        encryptedEnvelope: await seal(contextId),
      })
      assert.include([200, 204], own.status())
    })

  test('a versão dos dados de doação só vale dentro do formulário cifrado', async ({
    client,
    assert,
  }) => {
    const { password, accessToken, contextId, state } = await signIn(client)
    const { purpose } = routeNamed('v1.missionary.donation_settings.update').envelope!
    const encryptedEnvelope = await sealForm(
      await getSecurityEnvelopeService().publicKeyDescriptor(),
      { purpose, boundTo: contextId, data: { currentPassword: password, pix: PIX } }
    )

    const response = await send(client, 'v1.missionary.donation_settings.update', accessToken)
      .header('x-client-type', 'web')
      .json({ revision: 0, encryptedEnvelope })

    response.assertStatus(422)
    assert.equal(codeOf(response), 'E_INVALID_ENCRYPTED_ENVELOPE')
    assert.deepEqual(await state(), UNTOUCHED)
  })
})
