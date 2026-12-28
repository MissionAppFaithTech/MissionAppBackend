import { COUNTER_SYNC_LOCK_KEY } from '#constants/counter'
import { flushCounters } from '#jobs/counter/flush_counters_job'
import Like from '#models/like'
import MissionaryAgency from '#models/missionary_agency'
import Post from '#models/post'
import User from '#models/user'
import cache from '#services/shared/cache/cache'
import { allowBurst } from '#tests/functional/rate_limit/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  createActiveUser,
  createFollowableMissionary,
  pendingDelta,
} from '#tests/functional/user/follow_helpers'
import { settleAll } from '#utils/settle_all'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'

const PARALLEL_SAME_USER = 8
const PARALLEL_DISTINCT_USERS = 15

const likeUrl = {
  store: (id: string) => router.builder().params({ id }).make('v1.post_likes.store')!,
  destroy: (id: string) => router.builder().params({ id }).make('v1.post_likes.destroy')!,
}

test.group('Posts - likes concorrência real', (group) => {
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

  test('rajada paralela de like e unlike do mesmo usuário mantém 1 linha e delta exato', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const author = await createFollowableMissionary()
    userIds.push(supporter.id, author.user.id)
    agencyIds.push(author.agency.id)

    const post = await Post.create({
      missionaryId: author.missionary.id,
      content: 'Post sob concorrência',
      slug: uuidv7(),
    })

    const token = await loginAs(client, supporter, password)

    const likes = await settleAll(
      Array.from({ length: PARALLEL_SAME_USER }, () =>
        client.post(likeUrl.store(post.id)).bearerToken(token)
      )
    )
    likes.forEach((response) => response.assertStatus(200))

    assert.lengthOf(await Like.query().where('postId', post.id), 1)
    assert.equal(await pendingDelta('postLikes', post.id), 1)

    const unlikes = await settleAll(
      Array.from({ length: PARALLEL_SAME_USER }, () =>
        client.delete(likeUrl.destroy(post.id)).bearerToken(token)
      )
    )
    unlikes.forEach((response) => response.assertStatus(200))

    assert.lengthOf(await Like.query().where('postId', post.id), 0)
    assert.equal(await pendingDelta('postLikes', post.id), 0)
  })

  test('múltiplos usuários curtindo o mesmo post em paralelo com flush simultâneo convergem sem perda', async ({
    client,
    assert,
  }) => {
    const author = await createFollowableMissionary()
    userIds.push(author.user.id)
    agencyIds.push(author.agency.id)

    const post = await Post.create({
      missionaryId: author.missionary.id,
      content: 'Post popular sob flush',
      slug: uuidv7(),
    })

    const users = await settleAll(
      Array.from({ length: PARALLEL_DISTINCT_USERS }, () => createActiveUser())
    )
    userIds.push(...users.map((u) => u.user.id))

    const tokens = await settleAll(users.map((u) => loginAs(client, u.user, u.password)))

    const [responses] = await settleAll([
      settleAll(tokens.map((token) => client.post(likeUrl.store(post.id)).bearerToken(token))),
      flushCounters(),
    ])

    responses.forEach((response) => response.assertStatus(200))

    await flushCounters()
    await post.refresh()

    assert.equal(post.likesCount, PARALLEL_DISTINCT_USERS)
    assert.lengthOf(await Like.query().where('postId', post.id), PARALLEL_DISTINCT_USERS)
  })
})
