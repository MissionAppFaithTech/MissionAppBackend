import { serviceCounters } from '#services/shared/service_counters'
import { createTestUser } from '#tests/functional/auth/helpers'
import { withLimiterDown, withPaceLimit } from '#tests/functional/rate_limit/helpers'
import { expireAccess, refreshAs } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

const url = (name: string) => router.builder().make(name)!

test.group('Contagem de renovações e recusas (ADR-0051)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => void serviceCounters.take())

  test('conta cada resultado da renovação e recomeça depois de lida', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const login = await client
      .post(url('v1.auth.access_tokens.store'))
      .json({ login: user.email, password })
    const { data: issued } = login.body() as { data: IssuedSession }
    await refreshAs(client, issued)
    await expireAccess(issued)
    await refreshAs(client, issued)
    // O mesmo segredo de novo, dentro dos 30 s: os mesmos tokens
    await refreshAs(client, issued)

    assert.deepInclude(serviceCounters.take(), {
      'renewal.early': 1,
      'renewal.rotated': 1,
      'renewal.recovered': 1,
    })
    assert.deepEqual(serviceCounters.take(), {})
  })

  test('conta 401, 429 e 503 pela política da rota, e ignora o resto', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const login = await client
      .post(url('v1.auth.access_tokens.store'))
      .json({ login: user.email, password })
    const { accessToken } = (login.body() as { data: IssuedSession }).data
    const profile = () => client.get(url('v1.profile.show')).bearerToken(accessToken)
    serviceCounters.take()

    await client.get(url('v1.profile.show'))
    await profile()
    await withPaceLimit('user_read', 1, async () => {
      await profile()
      await profile()
    })
    await withLimiterDown(async () => {
      await client.patch(url('v1.profile.update')).bearerToken(accessToken).json({})
    })

    const counted = Object.entries(serviceCounters.take())
    const refusals = counted.filter(([name]) => name.startsWith('http.'))
    const total = (status: number) =>
      refusals
        .filter(([name]) => name.endsWith(`.${status}`))
        .reduce((sum, [, count]) => sum + count, 0)
    assert.equal(total(401), 1)
    assert.isAtLeast(total(429), 1)
    assert.equal(total(503), 1)
    assert.isTrue(refusals.every(([name]) => /^http\.[A-Za-z]+\.(401|409|429|503)$/.test(name)))
  })
})
