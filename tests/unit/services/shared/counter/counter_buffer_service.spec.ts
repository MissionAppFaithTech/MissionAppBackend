import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import cache from '#services/shared/cache/cache'
import { test } from '@japa/runner'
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
        await record([
          { target: 'userFollowers', id: targetId, delta: 1 },
          { target: 'userFollowing', id: actorId, delta: 1 },
        ])
        throw new Error('simulated commit failure')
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
