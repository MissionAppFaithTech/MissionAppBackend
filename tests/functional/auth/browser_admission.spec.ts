import env from '#start/env'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import {
  expectAccepted,
  expectStatus,
  withLimiterDown,
  withPaceLimit,
} from '#tests/functional/rate_limit/helpers'
import { BFF_SECRET_HEADER, CLIENT_IP_HEADER } from '#utils/client_ip'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

type ErrorBody = { code: string; meta?: { retryAfterSeconds?: number } }

const url = () => router.builder().make('v1.internal.auth.browser_admission.store')!

test.group('Auth - admissão do navegador (ADR-0047)', (group) => {
  const secret = randomBytes(32).toString('hex')

  group.each.setup(() => {
    const previous = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)
    return () => env.set('BFF_SHARED_SECRET', previous ?? '')
  })

  test('o site autenticado recebe 204 sem corpo e sem cache', async ({ client, assert }) => {
    const response = await client
      .post(url())
      .header(BFF_SECRET_HEADER, secret)
      .header(CLIENT_IP_HEADER, uniqueClientIp())

    response.assertStatus(204)
    assert.isEmpty(response.text())
    assert.equal(response.header('cache-control'), 'no-store')
  })

  test('sem o segredo do site, ou com o errado, responde 403', async ({ client, assert }) => {
    for (const wrong of ['', randomBytes(32).toString('hex')]) {
      const response = await client.post(url()).header(BFF_SECRET_HEADER, wrong)
      response.assertStatus(403)
      assert.equal((response.body() as ErrorBody).code, 'E_BFF_ONLY')
    }
  })

  test('limita por IP do visitante, com a espera real, e ignora o corpo', async ({
    client,
    assert,
  }) => {
    const visitor = uniqueClientIp()
    const admit = (ip: string, body: Record<string, unknown> = {}) =>
      client.post(url()).header(BFF_SECRET_HEADER, secret).header(CLIENT_IP_HEADER, ip).json(body)

    await withPaceLimit('browser_admission_ip', 1, async () => {
      await expectStatus(admit(visitor), 204)

      const limited = await admit(visitor, { ip: uniqueClientIp(), quota: 1000, key: 'outra' })
      limited.assertStatus(429)
      const body = limited.body() as ErrorBody
      assert.equal(limited.header('retry-after'), String(body.meta!.retryAfterSeconds))

      await expectAccepted(admit(uniqueClientIp()))
    })
  })

  test('com o limitador fora do ar, responde 503', async ({ client, assert }) => {
    await withLimiterDown(async () => {
      const response = await client
        .post(url())
        .header(BFF_SECRET_HEADER, secret)
        .header(CLIENT_IP_HEADER, uniqueClientIp())
      response.assertStatus(503)
      assert.equal((response.body() as ErrorBody).code, 'E_AUTH_UNAVAILABLE')
    })
  })
})
