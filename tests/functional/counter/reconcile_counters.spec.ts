import { COUNTER_SYNC_LOCK_KEY } from '#constants/counter'
import { reconcileCounters } from '#jobs/counter/reconcile_counters_job'
import Follower from '#models/follower'
import Like from '#models/like'
import Post from '#models/post'
import cache from '#services/shared/cache/cache'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import { createActiveMissionary, createActiveSupporter } from '#tests/functional/follower/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'

const buffer = new CounterBufferService()

test.group('Counters - reconciliação', (group) => {
  group.each.setup(async () => {
    await buffer.clearAll()
    await cache.del(COUNTER_SYNC_LOCK_KEY)
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await buffer.clearAll()
      await cache.del(COUNTER_SYNC_LOCK_KEY)
    }
  })

  test('corrige contadores divergentes de seguidores, seguindo e curtidas', async ({ assert }) => {
    const { user: follower } = await createActiveSupporter()
    const { user: target, missionary } = await createActiveMissionary()
    const post = await Post.create({ missionaryId: missionary.id, content: 'x', slug: uuidv7() })

    await Follower.create({ followerId: follower.id, followingId: target.id })
    await Like.create({ userId: follower.id, postId: post.id })
    target.followersCount = 99
    await target.save()
    post.likesCount = 50
    await post.save()

    const fixed = await reconcileCounters()

    assert.isAtLeast(fixed, 3)
    await follower.refresh()
    await target.refresh()
    await post.refresh()
    assert.equal(follower.followingCount, 1)
    assert.equal(target.followersCount, 1)
    assert.equal(post.likesCount, 1)
  })

  test('pula entidades com delta pendente ou em processamento para não competir com o flush', async ({
    assert,
  }) => {
    const { user: target } = await createActiveMissionary()
    target.followersCount = 10
    await target.save()
    await buffer.increment([{ target: 'userFollowers', id: target.id, delta: 1 }])

    await reconcileCounters()

    await target.refresh()
    assert.equal(target.followersCount, 10)
  })

  test('aborta com erro quando o lock permanece ocupado além das tentativas', async ({
    assert,
  }) => {
    const token = await cache.acquireLock(COUNTER_SYNC_LOCK_KEY, 30)

    try {
      await assert.rejects(
        () => reconcileCounters({ lockAttempts: 2, lockRetryDelayMs: 10 }),
        'counter sync lock unavailable; reconciliation aborted'
      )
    } finally {
      await cache.releaseLock(COUNTER_SYNC_LOCK_KEY, token!)
    }
  })
})
