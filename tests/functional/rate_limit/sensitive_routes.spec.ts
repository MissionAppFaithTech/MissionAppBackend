import { v7 as uuidv7 } from 'uuid'
import type { WindowPolicyName } from '#constants/rate_limit'
import User from '#models/user'
import env from '#start/env'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import {
  expectAccepted,
  expectStatus,
  withLimiterDown,
  withPaceLimit,
  withWindowLimit,
} from '#tests/functional/rate_limit/helpers'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import { BROWSER_ID_HEADER } from '#utils/rate_limit_subject'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { siteHeaders } from '#tests/helpers/browser_helper'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

type ErrorBody = { code: string; meta?: { retryAfterSeconds?: number } }
type Method = 'get' | 'post' | 'patch' | 'delete'
type Target = { label: string; method: Method; route: string }

const urlOf = (route: string) => router.builder().make(route)!
const url = {
  login: () => urlOf('v1.auth.access_tokens.store'),
  logout: () => urlOf('v1.auth.access_tokens.destroy'),
  logoutAll: () => urlOf('v1.auth.all_sessions.destroy'),
  changePassword: () => urlOf('v1.account_password.update'),
  forgotPassword: () => urlOf('v1.auth.forgot_password.store'),
  resetPassword: () => urlOf('v1.auth.reset_password.update'),
  publicProfile: (username: string) =>
    router.builder().params({ username }).make('v1.public.missionaries.show')!,
}

const LOGIN: Target = { label: 'login', method: 'post', route: 'v1.auth.access_tokens.store' }
const SUPPORTER: Target = { label: 'apoiador', method: 'post', route: 'v1.account.store' }
const MISSIONARY: Target = {
  label: 'missionário',
  method: 'post',
  route: 'v1.missionary_accounts.store',
}
const USERNAME: Target = {
  label: 'username',
  method: 'get',
  route: 'v1.username_availability.show',
}
const ENVELOPE: Target = {
  label: 'chave de envelope',
  method: 'get',
  route: 'v1.security.envelope_key.show',
}
const FORGOT: Target = {
  label: 'pedir nova senha',
  method: 'post',
  route: 'v1.auth.forgot_password.store',
}
const RESET: Target = {
  label: 'redefinir senha',
  method: 'patch',
  route: 'v1.auth.reset_password.update',
}

const send = (client: ApiClient, target: Target, ip: string, body: Record<string, unknown> = {}) =>
  client[target.method](urlOf(target.route)).header('X-Forwarded-For', ip).json(body)

const uniqueEmail = () => `limite_${randomBytes(8).toString('hex')}@example.com`

test.group('Rate limit - rotas sensíveis por IP (ADR-0047)', () => {
  test('{label}: recusa o pedido seguinte à reserva com a espera real, só naquele IP')
    .with([
      { ...LOGIN, policy: 'login_ip' as const },
      { ...SUPPORTER, policy: 'signup_ip' as const },
      { ...MISSIONARY, policy: 'signup_ip' as const },
      { ...USERNAME, policy: 'username_availability_ip' as const },
      { ...ENVELOPE, policy: 'envelope_key_ip' as const },
    ])
    .run(async ({ client, assert }, target) => {
      const ip = uniqueClientIp()

      await withPaceLimit(target.policy, 2, async () => {
        await expectAccepted(send(client, target, ip))
        await expectAccepted(send(client, target, ip))

        const limited = await send(client, target, ip)
        limited.assertStatus(429)
        const body = limited.body() as ErrorBody
        assert.equal(body.code, 'E_TOO_MANY_REQUESTS')
        assert.isAtLeast(body.meta!.retryAfterSeconds!, 50)
        assert.isAtMost(body.meta!.retryAfterSeconds!, 60)
        assert.equal(limited.header('retry-after'), String(body.meta!.retryAfterSeconds))

        await expectAccepted(send(client, target, uniqueClientIp()))
      })
    })

  test('{label}: limite por IP em janela')
    .with([
      { ...FORGOT, policy: 'forgot_password_ip' as const },
      { ...RESET, policy: 'reset_password_ip' as const },
    ])
    .run(async ({ client }, target) => {
      const ip = uniqueClientIp()

      await withWindowLimit(target.policy, 1, async () => {
        await expectAccepted(send(client, target, ip))
        await expectStatus(send(client, target, ip), 429)
        await expectAccepted(send(client, target, uniqueClientIp()))
      })
    })

  test('esgotar o cadastro não afeta o login, e alternar o perfil não dá mais vagas', async ({
    client,
  }) => {
    const ip = uniqueClientIp()

    await withPaceLimit('signup_ip', 1, async () => {
      await expectAccepted(send(client, SUPPORTER, ip))
      await expectStatus(send(client, MISSIONARY, ip), 429)
      await expectStatus(send(client, SUPPORTER, ip), 429)
      await expectAccepted(send(client, LOGIN, ip))
    })
  })
})

test.group('Rate limit - por e-mail, código e sessão (ADR-0047)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('{label}: conta o e-mail em qualquer rede, exista ou não a conta')
    .with([
      { ...LOGIN, policy: 'login_email' as const, field: 'login' },
      { ...SUPPORTER, policy: 'supporter_signup_email' as const, field: 'email' },
      { ...MISSIONARY, policy: 'missionary_signup_email' as const, field: 'email' },
      { ...FORGOT, policy: 'forgot_password_email' as const, field: 'login' },
    ])
    .run(async ({ client, assert }, { policy, field, ...target }) => {
      const { user } = await createTestUser()

      for (const email of [user.email, uniqueEmail()]) {
        const attempt = (value: string) =>
          send(client, target, uniqueClientIp(), { [field]: value })

        await withWindowLimit(policy, 1, async () => {
          await expectAccepted(attempt(email))

          const limited = await attempt(` ${email.toUpperCase()} `)
          limited.assertStatus(429)
          assert.isAtLeast(Number(limited.header('retry-after')), 50)

          await expectAccepted(attempt(uniqueEmail()))
        })
      }
    })

  test('variações do mesmo Gmail contam como um e-mail só', async ({ client }) => {
    const name = `limite${randomBytes(6).toString('hex')}`
    const attempt = (login: string) => send(client, LOGIN, uniqueClientIp(), { login })

    await withWindowLimit('login_email', 1, async () => {
      await expectAccepted(attempt(`${name}@gmail.com`))
      await expectStatus(attempt(`${name}+outra@gmail.com`), 429)
    })
  })

  test('a janela não se prolonga com tentativas recusadas e reabre no prazo', async ({
    client,
    assert,
  }) => {
    const login = uniqueEmail()
    const attempt = () => send(client, LOGIN, uniqueClientIp(), { login })

    await withWindowLimit(
      'login_email',
      1,
      async () => {
        await expectAccepted(attempt())
        await sleep(1000)
        const limited = await attempt()
        limited.assertStatus(429)
        assert.equal(limited.header('retry-after'), '1')

        await sleep(1100)
        await expectAccepted(attempt())
      },
      2
    )
  })

  test('login recusado não confere a senha nem conta como senha errada', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const attempt = (value: string) =>
      send(client, LOGIN, uniqueClientIp(), { login: user.email, password: value })

    await withWindowLimit('login_email', 1, async () => {
      const wrong = await attempt(randomPassword())
      assert.notEqual(wrong.status(), 429)
      await expectStatus(attempt(randomPassword()), 429)

      const refusedWithRightPassword = await attempt(password)
      refusedWithRightPassword.assertStatus(429)
      assert.notProperty(refusedWithRightPassword.body(), 'data')
    })

    const fresh = await User.findOrFail(user.id)
    assert.equal(fresh.loginAttempts, 1)
  })

  test('redefinir senha limita as tentativas do mesmo código', async ({ client }) => {
    const token = randomBytes(32).toString('hex')
    const attempt = (value: string) => send(client, RESET, uniqueClientIp(), { token: value })

    await withWindowLimit('reset_password_code', 1, async () => {
      await expectAccepted(attempt(token))
      await expectStatus(attempt(token), 429)
      await expectAccepted(attempt(randomBytes(32).toString('hex')))
    })
  })

  test('confirmar a senha atual tem limite por sessão, comum às rotas que a pedem', async ({
    client,
  }) => {
    const { user, password } = await createTestUser()
    const first = await loginAs(client, user, password)
    const second = await loginAs(client, user, password)
    const changePassword = (token: string) =>
      client.patch(url.changePassword()).bearerToken(token).json({})

    await withWindowLimit('password_confirmation_session', 1, async () => {
      await expectStatus(changePassword(first), 422)
      const email = await client.patch(urlOf('v1.account_email.update')).bearerToken(first).json({})
      email.assertStatus(429)
      const close = await client.delete(urlOf('v1.account.destroy')).bearerToken(first).json({})
      close.assertStatus(429)
      const donation = await client
        .patch(urlOf('v1.missionary.donation_settings.update'))
        .bearerToken(first)
        .json({})
      donation.assertStatus(429)

      await expectStatus(changePassword(second), 422)
    })
  })

  test('sair e encerrar todas as sessões têm limites próprios', async ({ client }) => {
    const { user, password } = await createTestUser()
    const token = await loginAs(client, user, password)

    await withWindowLimit('logout_session', 1, async () => {
      // Uma sessão desconhecida também conta
      const fid = uuidv7()
      const logout = () =>
        client
          .delete(url.logout())
          .headers(siteHeaders({ session: { contextId: fid } }))
          .json({ fid })
      await expectStatus(logout(), 401)
      await expectStatus(logout(), 429)
    })
    await withWindowLimit('logout_all_user', 1, async () => {
      await expectStatus(client.delete(url.logoutAll()).bearerToken(token), 204)

      const again = await loginAs(client, user, password)
      await expectStatus(client.delete(url.logoutAll()).bearerToken(again), 429)
    })
  })
})

test.group('Rate limit - por navegador (ADR-0047)', (group) => {
  const secret = randomBytes(32).toString('hex')

  group.each.setup(() => {
    const previous = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)
    return () => env.set('BFF_SHARED_SECRET', previous ?? '')
  })

  const cases: Array<Target & { policy: WindowPolicyName }> = [
    { ...LOGIN, policy: 'login_browser' },
    { ...SUPPORTER, policy: 'supporter_signup_browser' },
    { ...MISSIONARY, policy: 'missionary_signup_browser' },
    { ...USERNAME, policy: 'username_availability_browser' },
    { ...FORGOT, policy: 'forgot_password_browser' },
    { ...RESET, policy: 'reset_password_browser' },
  ]

  test('{label}: conta o navegador informado pelo site, em qualquer rede')
    .with(cases)
    .run(async ({ client, assert }, target) => {
      const browser = randomBytes(24).toString('base64url')
      const attempt = (id: string, usedSecret = secret) =>
        send(client, target, uniqueClientIp())
          .header(BFF_SECRET_HEADER, usedSecret)
          .header(BROWSER_ID_HEADER, id)

      await withWindowLimit(target.policy, 1, async () => {
        await expectAccepted(attempt(browser))
        await expectStatus(attempt(browser), 429)
        await expectAccepted(attempt(randomBytes(24).toString('base64url')))

        // NOTE: sem o segredo do site o header é ignorado: não conta nem bloqueia
        const forged = await attempt(browser, randomBytes(32).toString('hex'))
        assert.notEqual(forged.status(), 429)
      })
    })
})

test.group('Rate limit - Dragonfly do limitador fora do ar (ADR-0047)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('{label}: responde 503 com espera, sem seguir')
    .with([LOGIN, SUPPORTER, MISSIONARY, FORGOT, RESET])
    .run(async ({ client, assert }, target) => {
      await withLimiterDown(async () => {
        const response = await send(client, target, uniqueClientIp())

        response.assertStatus(503)
        const body = response.body() as ErrorBody
        assert.equal(body.code, 'E_AUTH_UNAVAILABLE')
        assert.isAbove(body.meta!.retryAfterSeconds!, 0)
        assert.equal(response.header('retry-after'), String(body.meta!.retryAfterSeconds))
      })
    })

  test('sair da conta continua funcionando', async ({ client }) => {
    const { user, password } = await createTestUser()
    const token = await loginAs(client, user, password)

    await withLimiterDown(async () => {
      await expectStatus(client.delete(url.logoutAll()).bearerToken(token), 204)
    })
  })

  test('o perfil público continua no ar, com 10% do limite em cada processo', async ({
    client,
    assert,
  }) => {
    const { user } = await createActiveMissionary()
    const ip = uniqueClientIp()
    const visit = () => client.get(url.publicProfile(user.username)).header('X-Forwarded-For', ip)

    // 10% de uma reserva de 20: dois pedidos passam, o terceiro espera
    await withPaceLimit(
      'public_profile',
      20,
      () =>
        withLimiterDown(async () => {
          await expectStatus(visit(), 200)
          await expectStatus(visit(), 200)

          const limited = await visit()
          limited.assertStatus(429)
          assert.isAbove((limited.body() as ErrorBody).meta!.retryAfterSeconds!, 0)
        }),
      20
    )
  })
})
