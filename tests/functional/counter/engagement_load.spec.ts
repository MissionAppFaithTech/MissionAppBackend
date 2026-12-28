import { COUNTER_SYNC_LOCK_KEY } from '#constants/counter'
import { flushCounters } from '#jobs/counter/flush_counters_job'
import { reconcileCounters } from '#jobs/counter/reconcile_counters_job'
import Follower from '#models/follower'
import Like from '#models/like'
import MissionaryAgency from '#models/missionary_agency'
import Post from '#models/post'
import User from '#models/user'
import cache from '#services/shared/cache/cache'
import { loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  createActiveUser,
  createFollowableMissionary,
  followUrl,
} from '#tests/functional/user/follow_helpers'
import { settleAll } from '#utils/settle_all'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { performance } from 'node:perf_hooks'
import { v7 as uuidv7 } from 'uuid'

const CONCURRENT_USERS = 30
const LOGIN_BATCH = 10
const P95_LATENCY_BUDGET_MS = 1_500

const likeUrl = {
  store: (id: string) => router.builder().params({ id }).make('v1.post_likes.store')!,
}

/**
 * Seam 7 — Teste de carga / latência (NF 2.5): valida que uma rajada simultânea
 * de follows e likes sobre os mesmos alvos "quentes" (1 missionário + 1 post)
 * não gera deadlock, mantém latência controlada graças ao buffer no Dragonfly
 * e converge com zero divergência após flush + reconciliação.
 */
test.group('Engagement - carga e latência em alvos quentes (NF 2.5)', (group) => {
  const userIds: string[] = []
  const agencyIds: string[] = []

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

  test('60 escritas simultâneas (30 follows + 30 likes) no mesmo alvo quente completam sem deadlock e com 0 drift', async ({
    client,
    assert,
  }) => {
    const target = await createFollowableMissionary()
    userIds.push(target.user.id)
    agencyIds.push(target.agency.id)

    const post = await Post.create({
      missionaryId: target.missionary.id,
      content: 'Post viral do domingo',
      slug: uuidv7(),
    })

    const actors = await settleAll(
      Array.from({ length: CONCURRENT_USERS }, () => createActiveUser())
    )
    userIds.push(...actors.map((a) => a.user.id))

    // NOTE: em grupos menores que os lugares de login da fila de senhas (ADR-0047):
    // o que este teste mede são as escritas, não o login
    const tokens: string[] = []
    for (let i = 0; i < actors.length; i += LOGIN_BATCH) {
      const batch = actors.slice(i, i + LOGIN_BATCH)
      tokens.push(...(await settleAll(batch.map((a) => loginAs(client, a.user, a.password)))))
    }

    const durations: number[] = []
    const timed = async (fn: () => Promise<{ assertStatus: (s: number) => void }>) => {
      const start = performance.now()
      const res = await fn()
      durations.push(performance.now() - start)
      res.assertStatus(200)
    }

    await settleAll([
      ...tokens.map((token) =>
        timed(() => client.post(followUrl.store(target.user.id)).bearerToken(token))
      ),
      ...tokens.map((token) => timed(() => client.post(likeUrl.store(post.id)).bearerToken(token))),
    ])

    durations.sort((a, b) => a - b)
    const p95 = durations[Math.floor(durations.length * 0.95) - 1]
    assert.isBelow(
      p95,
      P95_LATENCY_BUDGET_MS,
      `p95 de ${p95.toFixed(1)}ms excedeu orçamento de ${P95_LATENCY_BUDGET_MS}ms`
    )

    // Flush consolida todos os deltas em lote único
    await flushCounters()
    await target.user.refresh()
    await post.refresh()

    assert.equal(target.user.followersCount, CONCURRENT_USERS)
    assert.equal(post.likesCount, CONCURRENT_USERS)
    assert.lengthOf(await Follower.query().where('followingId', target.user.id), CONCURRENT_USERS)
    assert.lengthOf(await Like.query().where('postId', post.id), CONCURRENT_USERS)

    // Reconciliação não deve encontrar nenhuma divergência nos alvos testados
    const fixed = await reconcileCounters()
    assert.equal(fixed, 0)
  }).timeout(30_000)
})
