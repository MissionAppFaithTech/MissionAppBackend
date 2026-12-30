import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import { failFastConnection } from '#config/redis'
import User from '#models/user'
import cache from '#services/shared/cache/cache'
import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import { createTestUser } from '#tests/functional/auth/helpers'
import { settleAll } from '#utils/settle_all'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { Redis } from 'ioredis'
import { v7 as uuidv7 } from 'uuid'

const buffer = new CounterBufferService()

test.group('CounterBufferService', (group) => {
  group.each.setup(async () => {
    await buffer.clearAll()
    return async () => {
      await buffer.clearAll()
    }
  })

  test('increment() acumula deltas em múltiplos alvos atomicamente e pending() soma pendente + processamento', async ({
    assert,
  }) => {
    const u1 = uuidv7()
    const u2 = uuidv7()

    await buffer.increment([
      { target: 'userFollowers', id: u1, delta: 2 },
      { target: 'userFollowing', id: u2, delta: 1 },
    ])
    await buffer.drain('userFollowers')
    await buffer.increment([{ target: 'userFollowers', id: u1, delta: 3 }])

    const followersOverlay = await buffer.pending('userFollowers', [u1, u1, uuidv7()])
    const followingOverlay = await buffer.pending('userFollowing', [u2])

    assert.equal(followersOverlay.get(u1), 5)
    assert.equal(followersOverlay.size, 1)
    assert.equal(followingOverlay.get(u2), 1)
  })

  test('withCompensatedDeltas() compensa deltas no Dragonfly quando a transação falha após gravá-los', async ({
    assert,
  }) => {
    const targetId = uuidv7()
    const actorId = uuidv7()

    await assert.rejects(async () => {
      await buffer.withCompensatedDeltas(async (record) => {
        await db.transaction(async (trx) => {
          await record(
            [
              { target: 'userFollowers', id: targetId, delta: 1 },
              { target: 'userFollowing', id: actorId, delta: 1 },
            ],
            trx
          )
          throw new Error('simulated commit failure')
        })
      })
    }, 'simulated commit failure')

    const followersOverlay = await buffer.pending('userFollowers', [targetId])
    const followingOverlay = await buffer.pending('userFollowing', [actorId])

    assert.equal(followersOverlay.get(targetId) ?? 0, 0)
    assert.equal(followingOverlay.get(actorId) ?? 0, 0)
  })

  test('pending() é fail-open quando o cache falha e devolve mapa vazio', async ({ assert }) => {
    const originalHmget = cache.hmget.bind(cache)
    cache.hmget = async () => {
      throw new Error('dragonfly down')
    }

    try {
      const overlay = await buffer.pending('postLikes', [uuidv7()])
      assert.equal(overlay.size, 0)
    } finally {
      cache.hmget = originalHmget
    }
  })

  test('dirtyIds() é fail-closed quando o cache falha e inclui ids com delta líquido zero ainda em voo', async ({
    assert,
  }) => {
    const id = uuidv7()
    await buffer.increment([{ target: 'postLikes', id, delta: 1 }])
    await buffer.increment([{ target: 'postLikes', id, delta: -1 }])

    // NOTE: mesmo com soma 0, o campo existe no hash pendente até o flush limpar —
    // a reconciliação deve pular o id enquanto estiver em voo
    const dirty = await buffer.dirtyIds('postLikes', [id, uuidv7()])
    assert.isTrue(dirty.has(id))
    assert.equal(dirty.size, 1)

    const originalHmget = cache.hmget.bind(cache)
    cache.hmget = async () => {
      throw new Error('dragonfly down')
    }

    try {
      await assert.rejects(() => buffer.dirtyIds('postLikes', [id]), 'dragonfly down')
    } finally {
      cache.hmget = originalHmget
    }
  })

  test('withPendingDelta() nunca devolve valor negativo', ({ assert }) => {
    const id = uuidv7()
    const overlay = new Map([[id, -10]])

    assert.equal(withPendingDelta(3, overlay, id), 0)
    assert.equal(withPendingDelta(3, new Map([[id, 2]]), id), 5)
    assert.equal(withPendingDelta(3, new Map(), id), 3)
  })
})

test.group('CounterBufferService - sem o Dragonfly (ADR-0051)', (group) => {
  const redis = new Redis({ ...failFastConnection, port: 1, lazyConnect: true })
  redis.on('error', () => {})
  const withoutDragonfly = new CounterBufferService(new OptionalCacheClient(redis))
  const users: User[] = []

  group.setup(() => () => redis.disconnect())
  group.each.setup(async () => {
    for (let count = 0; count < 2; count++) {
      const { user } = await createTestUser()
      users.push(user)
    }
    return async () => {
      await User.query()
        .whereIn(
          'id',
          users.splice(0).map(({ id }) => id)
        )
        .delete()
    }
  })

  /** Uma pessoa passa a seguir a outra; `fail` desfaz tudo no fim. */
  const follow = (follower: User, followed: User, fail = false) =>
    withoutDragonfly.withCompensatedDeltas((record) =>
      db.transaction(async (trx) => {
        await record(
          [
            { target: 'userFollowers', id: followed.id, delta: 1 },
            { target: 'userFollowing', id: follower.id, delta: 1 },
          ],
          trx
        )
        if (fail) throw new Error('simulated commit failure')
      })
    )
  const counters = async () => {
    const counts: number[][] = []
    for (const user of users) {
      await user.refresh()
      counts.push([user.followersCount, user.followingCount])
    }
    return counts
  }

  test('soma direto no banco, e desfaz junto com a transação', async ({ assert }) => {
    const [ana, bruno] = users
    await assert.rejects(() => follow(ana, bruno, true), 'simulated commit failure')
    assert.deepEqual(await counters(), [
      [0, 0],
      [0, 0],
    ])

    await follow(ana, bruno)
    assert.deepEqual(await counters(), [
      [0, 1],
      [1, 0],
    ])
  })

  test('duas pessoas que se seguem ao mesmo tempo não travam uma à outra', async ({ assert }) => {
    const [ana, bruno] = users
    const rounds = 10
    await settleAll(
      Array.from({ length: rounds }).flatMap(() => [follow(ana, bruno), follow(bruno, ana)])
    )
    assert.deepEqual(await counters(), [
      [rounds, rounds],
      [rounds, rounds],
    ])
  })
})
