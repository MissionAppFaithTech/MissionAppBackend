import { COUNTER_SYNC_LOCK_KEY } from '#constants/counter'
import { flushCounters } from '#jobs/counter/flush_counters_job'
import Follower from '#models/follower'
import MissionaryAgency from '#models/missionary_agency'
import User from '#models/user'
import cache from '#services/shared/cache/cache'
import { allowBurst } from '#tests/functional/rate_limit/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  createActiveUser,
  createFollowableMissionary,
  followUrl,
  pendingDelta,
} from '#tests/functional/user/follow_helpers'
import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'

const PARALLEL_SAME_USER = 8
const PARALLEL_DISTINCT_USERS = 15

/**
 * NOTE: sem `wrapInGlobalTransaction` de propósito — a transação global prende
 * uma única conexão e serializaria os pedidos, escondendo corridas reais de
 * `INSERT … ON CONFLICT`, `DELETE` e `flushCounters()` concorrente.
 */
test.group('Users - follow concorrência real', (group) => {
  const userIds: string[] = []
  const agencyIds: string[] = []

  group.each.setup(() => allowBurst('user_engagement'))
  group.each.setup(async () => {
    await clearCounterBuffers()
    await cache.del(COUNTER_SYNC_LOCK_KEY)
  })

  group.each.teardown(async () => {
    if (userIds.length > 0) {
      await User.query().whereIn('id', userIds.splice(0)).delete()
    }
    if (agencyIds.length > 0) {
      await MissionaryAgency.query().whereIn('id', agencyIds.splice(0)).delete()
    }
    await clearCounterBuffers()
    await cache.del(COUNTER_SYNC_LOCK_KEY)
  })

  test('rajada paralela de follow e unfollow do mesmo usuário mantém 1 linha e delta exato', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const target = await createFollowableMissionary()
    userIds.push(supporter.id, target.user.id)
    agencyIds.push(target.agency.id)

    const token = await loginAs(client, supporter, password)

    const follows = await settleAll(
      Array.from({ length: PARALLEL_SAME_USER }, () =>
        client.post(followUrl.store(target.user.id)).bearerToken(token)
      )
    )
    follows.forEach((response) => response.assertStatus(200))

    assert.lengthOf(await Follower.query().where('followerId', supporter.id), 1)
    assert.equal(await pendingDelta('userFollowers', target.user.id), 1)
    assert.equal(await pendingDelta('userFollowing', supporter.id), 1)

    const unfollows = await settleAll(
      Array.from({ length: PARALLEL_SAME_USER }, () =>
        client.delete(followUrl.destroy(target.user.id)).bearerToken(token)
      )
    )
    unfollows.forEach((response) => response.assertStatus(200))

    assert.lengthOf(await Follower.query().where('followerId', supporter.id), 0)
    assert.equal(await pendingDelta('userFollowers', target.user.id), 0)
    assert.equal(await pendingDelta('userFollowing', supporter.id), 0)
  })

  test('múltiplos apoiadores seguindo o mesmo missionário em paralelo com flush simultâneo convergem sem perda', async ({
    client,
    assert,
  }) => {
    const target = await createFollowableMissionary()
    userIds.push(target.user.id)
    agencyIds.push(target.agency.id)

    const supporters = await settleAll(
      Array.from({ length: PARALLEL_DISTINCT_USERS }, () => createActiveUser())
    )
    userIds.push(...supporters.map((s) => s.user.id))

    const tokens = await settleAll(supporters.map((s) => loginAs(client, s.user, s.password)))

    // Intercala um flush real no meio da rajada de follows concorrentes
    const [responses] = await settleAll([
      settleAll(
        tokens.map((token) => client.post(followUrl.store(target.user.id)).bearerToken(token))
      ),
      flushCounters(),
    ])

    responses.forEach((response) => response.assertStatus(200))

    // Flush final consolida os deltas restantes no PostgreSQL
    await flushCounters()

    await target.user.refresh()
    assert.equal(target.user.followersCount, PARALLEL_DISTINCT_USERS)
    assert.lengthOf(
      await Follower.query().where('followingId', target.user.id),
      PARALLEL_DISTINCT_USERS
    )

    for (const s of supporters) {
      await s.user.refresh()
      assert.equal(s.user.followingCount, 1)
    }
  })
})
