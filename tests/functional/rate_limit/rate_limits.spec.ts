import { USER_POLICY_BY_ROUTE } from '#constants/rate_limit'
import { createTestUser } from '#tests/functional/auth/helpers'
import { expireAccess, refreshAs, siteHeaders } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import type { ApiClient } from '@japa/api-client'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import { expectStatus, withLimiterDown, withPaceLimit } from '#tests/functional/rate_limit/helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { setTimeout as sleep } from 'node:timers/promises'

type ErrorBody = { message: string; code: string; meta?: { retryAfterSeconds?: number } }

const PUBLIC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=60'
const PRIVATE_CACHE_CONTROL = 'private, no-store'

const url = {
  profile: () => router.builder().make('v1.profile.show')!,
  updateProfile: () => router.builder().make('v1.profile.update')!,
  uploads: () => router.builder().make('v1.media_uploads.store')!,
  completion: (id: string) =>
    router.builder().params({ id }).make('v1.media_upload_completions.store')!,
  logout: () => router.builder().make('v1.auth.access_tokens.destroy')!,
  session: () => router.builder().make('v1.auth.session.show')!,
  viewerProjects: () => router.builder().make('v1.viewer_impact_projects.index')!,
  impactProjects: () => router.builder().make('v1.impact_projects.index')!,
  impactProject: (id: string) => router.builder().params({ id }).make('v1.impact_projects.show')!,
  publicProfile: (username: string) =>
    router.builder().params({ username }).make('v1.public.missionaries.show')!,
  agencies: () => router.builder().make('v1.missionary_agencies.index')!,
}

async function loggedUser(client: ApiClient) {
  const { user, password } = await createTestUser()
  const response = await client
    .post(router.builder().make('v1.auth.access_tokens.store')!)
    .json({ login: user.email, password })
  const issued = (response.body() as { data: IssuedSession }).data
  return { user, issued, token: issued.accessToken }
}

test.group('Rate limit - usuário autenticado (ADR-0047)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('limita as leituras por usuário, com envelope e a espera real', async ({
    client,
    assert,
  }) => {
    const { token } = await loggedUser(client)
    const read = () => client.get(url.profile()).bearerToken(token)

    await withPaceLimit('user_read', 1, async () => {
      await expectStatus(read(), 200)

      const limited = await read()
      limited.assertStatus(429)
      const body = limited.body() as ErrorBody
      assert.equal(body.message, 'Muitas requisições em sequência. Tente novamente em instantes.')
      assert.equal(body.code, 'E_TOO_MANY_REQUESTS')
      assert.equal(limited.header('retry-after'), String(body.meta!.retryAfterSeconds))
    })
  })

  test('volta a aceitar depois da espera informada', async ({ client, assert }) => {
    const { token } = await loggedUser(client)
    const read = () => client.get(url.profile()).bearerToken(token)

    // 60 por minuto: uma permissão nova a cada segundo
    await withPaceLimit(
      'user_read',
      1,
      async () => {
        await expectStatus(read(), 200)
        const limited = await read()
        limited.assertStatus(429)
        const wait = Number(limited.header('retry-after'))
        assert.equal(wait, 1)

        await sleep(wait * 1000)
        await expectStatus(read(), 200)
      },
      60
    )
  })

  test('dois usuários na mesma rede não dividem o limite; o mesmo usuário em duas redes, sim', async ({
    client,
  }) => {
    const sharedIp = uniqueClientIp()
    const first = await loggedUser(client)
    const second = await loggedUser(client)
    const read = (token: string, ip: string) =>
      client.get(url.profile()).header('X-Forwarded-For', ip).bearerToken(token)

    await withPaceLimit('user_read', 1, async () => {
      await expectStatus(read(first.token, sharedIp), 200)
      await expectStatus(read(second.token, sharedIp), 200)
      await expectStatus(read(first.token, uniqueClientIp()), 429)
    })
  })

  test('as rotas com política própria existem', ({ assert }) => {
    for (const name of Object.keys(USER_POLICY_BY_ROUTE)) assert.isTrue(router.has(name), name)
  })

  test('escrever não consome o limite de leitura, nem o contrário', async ({ client }) => {
    const { token } = await loggedUser(client)
    const write = () => client.patch(url.updateProfile()).bearerToken(token).json({})
    const read = () => client.get(url.profile()).bearerToken(token)

    await withPaceLimit('user_write', 1, () =>
      withPaceLimit('user_read', 1, async () => {
        const first = await write()
        if (first.status() === 429) throw new Error('a primeira escrita foi recusada')
        await expectStatus(write(), 429)
        await expectStatus(read(), 200)
        await expectStatus(read(), 429)
      })
    )
  })

  test('iniciar e concluir upload têm limites próprios', async ({ client }) => {
    const { token } = await loggedUser(client)
    const start = () => client.post(url.uploads()).bearerToken(token).json({})
    const complete = () =>
      client
        .post(url.completion('01900000-0000-7000-8000-000000000000'))
        .bearerToken(token)
        .json({})

    await withPaceLimit('user_upload_start', 1, () =>
      withPaceLimit('user_upload_completion', 1, async () => {
        await expectStatus(start(), 422)
        await expectStatus(start(), 429)
        await expectStatus(complete(), 404)
        await expectStatus(complete(), 429)
      })
    )
  })

  test('sair não consome o limite de escritas', async ({ client }) => {
    const { token, issued } = await loggedUser(client)

    await withPaceLimit('user_write', 1, async () => {
      await client.patch(url.updateProfile()).bearerToken(token).json({})
      await expectStatus(client.patch(url.updateProfile()).bearerToken(token).json({}), 429)

      const logout = await client
        .delete(url.logout())
        .headers(siteHeaders(issued))
        .json({ fid: issued.session.fid })
      logout.assertStatus(204)
    })
  })

  test('a leitura pública conta pelo IP, com ou sem token; a privada, pela pessoa', async ({
    client,
  }) => {
    const ip = uniqueClientIp()
    const { token } = await loggedUser(client)
    const other = await loggedUser(client)
    const shared = () => client.get(url.impactProjects()).header('X-Forwarded-For', ip)
    const own = () => client.get(url.viewerProjects()).header('X-Forwarded-For', ip)

    await withPaceLimit('public_content', 1, async () => {
      await expectStatus(shared().bearerToken(token), 200)
      await expectStatus(shared().bearerToken('token-invalido'), 429)
      await expectStatus(shared(), 429)
      await expectStatus(own().bearerToken(token), 200)
    })
    await withPaceLimit('user_read', 1, async () => {
      await expectStatus(own().bearerToken(other.token), 200)
      await expectStatus(own().bearerToken(other.token), 429)
    })
  })

  test('um token recusado não gasta o limite de ninguém', async ({ client }) => {
    const { token } = await loggedUser(client)
    const altered = `${token.slice(0, -4)}AAAA`

    await withPaceLimit('user_read', 1, async () => {
      await expectStatus(client.get(url.profile()).bearerToken(altered), 401)
      await expectStatus(client.get(url.profile()).bearerToken(token), 200)
    })
  })

  test('conferir a sessão e renovar têm limites próprios, por conta e por sessão', async ({
    client,
  }) => {
    const { token, issued } = await loggedUser(client)
    const other = await loggedUser(client)
    const check = () => client.get(url.session()).bearerToken(token)

    await withPaceLimit('session_check', 1, async () => {
      await expectStatus(check(), 200)
      await expectStatus(check(), 429)
    })
    await expireAccess(issued)
    await expireAccess(other.issued)
    await withPaceLimit('refresh_session', 1, async () => {
      const first = await refreshAs(client, issued)
      first.assertStatus(200)
      const renewed = (first.body() as { data: IssuedSession }).data
      // O limite recusa antes do escritor: o segredo novo continua valendo
      await expectStatus(refreshAs(client, renewed), 429)
      await expectStatus(refreshAs(client, other.issued), 200)
    })
  })

  test('com o Dragonfly do limitador fora do ar, lê e não escreve', async ({ client, assert }) => {
    const { token } = await loggedUser(client)

    await withLimiterDown(async () => {
      // Uma página faz várias leituras de uma vez: a pessoa mantém o próprio limite
      for (let read = 0; read < 10; read++) {
        await expectStatus(client.get(url.profile()).bearerToken(token), 200)
      }

      const write = await client.patch(url.updateProfile()).bearerToken(token).json({})
      write.assertStatus(503)
      assert.equal((write.body() as ErrorBody).code, 'E_AUTH_UNAVAILABLE')
    })
  })
})

test.group('Rate limit - leituras públicas independentes (ADR-0047)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('esgotar conteúdo não bloqueia o perfil nem a doação no mesmo IP', async ({ client }) => {
    const { user } = await createActiveMissionary()
    const ip = uniqueClientIp()
    const visit = (path: string) => client.get(path).header('X-Forwarded-For', ip)
    const donation = router
      .builder()
      .params({ username: user.username })
      .make('v1.public.missionaries.donation')!

    await withPaceLimit('public_content', 1, () =>
      withPaceLimit('public_profile', 1, () =>
        withPaceLimit('public_donation', 1, async () => {
          await expectStatus(visit(url.impactProjects()), 200)
          await expectStatus(visit(url.impactProjects()), 429)
          await expectStatus(visit(url.publicProfile(user.username)), 200)
          await expectStatus(visit(url.publicProfile(user.username)), 429)
          await expectStatus(visit(donation), 200)
          await expectStatus(visit(donation), 429)
        })
      )
    )
  })
})

test.group('Leitura pública - Cache-Control (ADR-0045)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('a leitura pública é curta e igual para todos; a de quem está logado é privada', async ({
    client,
    assert,
  }) => {
    const { user } = await createActiveMissionary()
    const { token } = await loggedUser(client)

    for (const path of [url.impactProjects(), url.publicProfile(user.username), url.agencies()]) {
      const anonymous = await client.get(path)
      const withToken = await client.get(path).bearerToken(token)
      anonymous.assertStatus(200)
      assert.equal(anonymous.header('cache-control'), PUBLIC_CACHE_CONTROL, path)
      assert.equal(withToken.header('cache-control'), PUBLIC_CACHE_CONTROL, path)
      assert.deepEqual(withToken.body(), anonymous.body(), path)
    }

    const own = await client.get(url.viewerProjects()).bearerToken(token)
    own.assertStatus(200)
    assert.equal(own.header('cache-control'), PRIVATE_CACHE_CONTROL)
  })

  test('erro anônimo não é cacheado', async ({ client, assert }) => {
    const missing = await client
      .get(url.impactProject('01900000-0000-7000-8000-000000000000'))
      .header('X-Forwarded-For', uniqueClientIp())

    missing.assertStatus(404)
    assert.equal(missing.header('cache-control'), 'no-store')
  })
})
