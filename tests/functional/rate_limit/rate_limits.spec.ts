import { createTestUser } from '#tests/functional/auth/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import { withRateLimitAt } from '#tests/functional/rate_limit/helpers'
import cache from '#services/shared/cache/cache'
import env from '#start/env'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

type ErrorBody = { message: string; code: string; meta?: { retryAfterSeconds?: number } }

const USER_LIMIT = 700
const PUBLIC_READ_IP_LIMIT = 1500
const PUBLIC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=60'
const PRIVATE_CACHE_CONTROL = 'private, no-store'

const url = {
  profile: () => router.builder().make('v1.profile.show')!,
  impactProjects: () => router.builder().make('v1.impact_projects.index')!,
  impactProject: (id: string) => router.builder().params({ id }).make('v1.impact_projects.show')!,
  publicProfile: (username: string) =>
    router.builder().params({ username }).make('v1.public.missionaries.show')!,
  agencies: () => router.builder().make('v1.missionary_agencies.index')!,
  signup: () => router.builder().make('v1.missionary_accounts.store')!,
  usernameAvailability: () => router.builder().make('v1.username_availability.show')!,
}

const userBucket = (userId: string) => `rate_limit:user:${userId}`
const publicProfileIpBucket = (ip: string) => `rate_limit:public_profile:ip:${ip}`

async function loggedUser(client: Parameters<typeof loginAs>[0]) {
  const { user, password } = await createTestUser()
  return { user, token: await loginAs(client, user, password) }
}

test.group('Rate limit - usuário autenticado por userId (ADR-0045)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('limita a 700 requisições por minuto por usuário, com envelope e Retry-After', async ({
    client,
    assert,
  }) => {
    const { user, token } = await loggedUser(client)

    await withRateLimitAt(userBucket(user.id), USER_LIMIT - 1, async () => {
      const lastAllowed = await client.get(url.profile()).bearerToken(token)
      lastAllowed.assertStatus(200)

      const limited = await client.get(url.profile()).bearerToken(token)
      limited.assertStatus(429)
      assert.equal(limited.header('retry-after'), '60')
      assert.deepEqual(limited.body() as ErrorBody, {
        message: 'Muitas requisições em sequência. Tente novamente em instantes.',
        code: 'E_TOO_MANY_REQUESTS',
        meta: { retryAfterSeconds: 60 },
      })
    })
  })

  test('dois usuários atrás do mesmo IP não dividem o orçamento', async ({ client }) => {
    const sharedIp = uniqueClientIp()
    const first = await loggedUser(client)
    const second = await loggedUser(client)

    await withRateLimitAt(userBucket(first.user.id), USER_LIMIT, async () => {
      const limited = await client
        .get(url.profile())
        .header('X-Forwarded-For', sharedIp)
        .bearerToken(first.token)
      limited.assertStatus(429)

      const other = await client
        .get(url.profile())
        .header('X-Forwarded-For', sharedIp)
        .bearerToken(second.token)
      other.assertStatus(200)
    })
  })

  test('o mesmo usuário em dois IPs usa um orçamento só', async ({ client }) => {
    const { user, token } = await loggedUser(client)

    await withRateLimitAt(userBucket(user.id), USER_LIMIT - 1, async () => {
      const fromWifi = await client
        .get(url.profile())
        .header('X-Forwarded-For', uniqueClientIp())
        .bearerToken(token)
      fromWifi.assertStatus(200)

      const fromMobile = await client
        .get(url.profile())
        .header('X-Forwarded-For', uniqueClientIp())
        .bearerToken(token)
      fromMobile.assertStatus(429)
    })
  })

  test('leitura pública logada conta no orçamento do usuário, nunca no do IP', async ({
    client,
    assert,
  }) => {
    const ip = uniqueClientIp()
    const { user, token } = await loggedUser(client)

    await withRateLimitAt(publicProfileIpBucket(ip), PUBLIC_READ_IP_LIMIT, async () => {
      const anonymous = await client.get(url.impactProjects()).header('X-Forwarded-For', ip)
      anonymous.assertStatus(429)

      const logged = await client
        .get(url.impactProjects())
        .header('X-Forwarded-For', ip)
        .bearerToken(token)
      logged.assertStatus(200)
      // NOTE: a leitura logada não consome o orçamento do IP
      assert.equal(await cache.get(publicProfileIpBucket(ip)), String(PUBLIC_READ_IP_LIMIT + 1))
    })

    await withRateLimitAt(userBucket(user.id), USER_LIMIT, async () => {
      const limited = await client
        .get(url.impactProjects())
        .header('X-Forwarded-For', uniqueClientIp())
        .bearerToken(token)
      limited.assertStatus(429)
    })
  })

  test('token inválido é tratado como anônimo e conta pelo IP', async ({ client }) => {
    const ip = uniqueClientIp()

    await withRateLimitAt(publicProfileIpBucket(ip), PUBLIC_READ_IP_LIMIT, async () => {
      const response = await client
        .get(url.impactProjects())
        .header('X-Forwarded-For', ip)
        .bearerToken('token-invalido')
      response.assertStatus(429)
    })
  })
})

test.group('Rate limit - leitura pública anônima por IP (ADR-0045)', (group) => {
  let previousSecret: string | undefined
  const secret = randomBytes(32).toString('hex')

  group.each.setup(async () => {
    previousSecret = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      env.set('BFF_SHARED_SECRET', previousSecret ?? '')
      await rollback()
    }
  })

  test('o teto por IP é 1500 por minuto, alto para redes compartilhadas', async ({ client }) => {
    const ip = uniqueClientIp()

    await withRateLimitAt(publicProfileIpBucket(ip), PUBLIC_READ_IP_LIMIT - 1, async () => {
      const lastAllowed = await client.get(url.impactProjects()).header('X-Forwarded-For', ip)
      lastAllowed.assertStatus(200)

      const limited = await client.get(url.impactProjects()).header('X-Forwarded-For', ip)
      limited.assertStatus(429)
    })
  })

  test('o servidor do BFF sem IP de usuário tem orçamento próprio de 1500 por minuto', async ({
    client,
  }) => {
    const bucket = 'rate_limit:public_profile:bff_server'

    await withRateLimitAt(bucket, PUBLIC_READ_IP_LIMIT - 1, async () => {
      const lastAllowed = await client
        .get(url.impactProjects())
        .header('X-Forwarded-For', uniqueClientIp())
        .header(BFF_SECRET_HEADER, secret)
      lastAllowed.assertStatus(200)

      const limited = await client
        .get(url.impactProjects())
        .header('X-Forwarded-For', uniqueClientIp())
        .header(BFF_SECRET_HEADER, secret)
      limited.assertStatus(429)
    })
  })
})

test.group('Rate limit - rotas sensíveis continuam por IP (ADR-0045)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('o cadastro de missionário segue em 10 por hora por IP, mesmo com token', async ({
    client,
  }) => {
    const ip = uniqueClientIp()
    const { token } = await loggedUser(client)

    await withRateLimitAt(`rate_limit:missionary_signup:ip:${ip}`, 10, async () => {
      const response = await client
        .post(url.signup())
        .header('X-Forwarded-For', ip)
        .bearerToken(token)
        .json({})
      response.assertStatus(429)
    })
  })

  test('a disponibilidade de username segue em 20 por minuto por IP, mesmo com token', async ({
    client,
  }) => {
    const ip = uniqueClientIp()
    const { token } = await loggedUser(client)

    await withRateLimitAt(`rate_limit:username_availability:ip:${ip}`, 20, async () => {
      const response = await client
        .get(url.usernameAvailability())
        .qs({ username: 'livre_123' })
        .header('X-Forwarded-For', ip)
        .bearerToken(token)
      response.assertStatus(429)
    })
  })
})

test.group('Leitura pública - Cache-Control (ADR-0045)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('resposta anônima é pública e curta; a logada é privada', async ({ client, assert }) => {
    const { user } = await createActiveMissionary()
    const { token } = await loggedUser(client)

    for (const path of [url.impactProjects(), url.publicProfile(user.username), url.agencies()]) {
      const anonymous = await client.get(path).header('X-Forwarded-For', uniqueClientIp())
      anonymous.assertStatus(200)
      assert.equal(anonymous.header('cache-control'), PUBLIC_CACHE_CONTROL, path)
      assert.include(anonymous.header('vary') ?? '', 'Authorization', path)

      const logged = await client.get(path).bearerToken(token)
      logged.assertStatus(200)
      assert.equal(logged.header('cache-control'), PRIVATE_CACHE_CONTROL, path)
    }
  })

  test('erro anônimo não é cacheado', async ({ client, assert }) => {
    const missing = await client
      .get(url.impactProject('01900000-0000-7000-8000-000000000000'))
      .header('X-Forwarded-For', uniqueClientIp())

    missing.assertStatus(404)
    assert.equal(missing.header('cache-control'), 'no-store')
  })
})
