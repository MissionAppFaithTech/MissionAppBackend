import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import Follower from '#models/follower'
import cache from '#services/shared/cache/cache'
import { loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  clearEngagementRateLimit,
  createActiveUser,
  createFollowableMissionary,
  ENGAGEMENT_RATE_LIMIT,
  followUrl,
  pendingDelta,
} from '#tests/functional/user/follow_helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

test.group('Users - follow / unfollow', (group) => {
  group.each.setup(async () => {
    await clearCounterBuffers()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await clearCounterBuffers()
    }
  })

  test('exige autenticação em todas as rotas de follow', async ({ client }) => {
    const id = uuidv7()
    const getRes = await client.get(followUrl.show(id))
    const postRes = await client.post(followUrl.store(id))
    const deleteRes = await client.delete(followUrl.destroy(id))
    getRes.assertStatus(401)
    postRes.assertStatus(401)
    deleteRes.assertStatus(401)
  })

  test('apoiador segue e deixa de seguir missionário com idempotência e buffer no Dragonfly', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const { user: missionary } = await createFollowableMissionary()
    const token = await loginAs(client, supporter, password)

    const before = await client.get(followUrl.show(missionary.id)).bearerToken(token)
    before.assertStatus(200)
    before.assertBodyContains({ data: { follow: { following: false, followersCount: 0 } } })

    const follow = await client.post(followUrl.store(missionary.id)).bearerToken(token)
    follow.assertStatus(200)
    follow.assertBodyContains({ data: { follow: { following: true, followersCount: 1 } } })
    assert.equal(await pendingDelta('userFollowers', missionary.id), 1)
    assert.equal(await pendingDelta('userFollowing', supporter.id), 1)

    // NOTE: clique repetido é idempotente — não duplica linha nem delta
    const again = await client.post(followUrl.store(missionary.id)).bearerToken(token)
    again.assertStatus(200)
    again.assertBodyContains({ data: { follow: { following: true, followersCount: 1 } } })
    assert.lengthOf(await Follower.query().where('followerId', supporter.id), 1)
    assert.equal(await pendingDelta('userFollowers', missionary.id), 1)

    // Perfil público expõe `id` e contador imediato com overlay (sem `following` do visitante)
    const publicProfile = await client.get(
      router
        .builder()
        .params({ username: missionary.username! })
        .make('v1.public.missionaries.show')!
    )
    publicProfile.assertStatus(200)
    publicProfile.assertBodyContains({
      data: { missionary: { id: missionary.id, followersCount: 1, followingCount: 0 } },
    })
    assert.notProperty(
      (publicProfile.body() as { data: { missionary: Record<string, unknown> } }).data.missionary,
      'following'
    )

    // /account/profile do apoiador também reflete `followingCount` imediato com overlay
    const ownProfile = await client
      .get(router.builder().make('v1.profile.show')!)
      .bearerToken(token)
    ownProfile.assertStatus(200)
    ownProfile.assertBodyContains({ data: { user: { followingCount: 1, followersCount: 0 } } })

    const unfollow = await client.delete(followUrl.destroy(missionary.id)).bearerToken(token)
    unfollow.assertStatus(200)
    unfollow.assertBodyContains({ data: { follow: { following: false, followersCount: 0 } } })
    assert.equal(await pendingDelta('userFollowers', missionary.id), 0)
    assert.equal(await pendingDelta('userFollowing', supporter.id), 0)

    // Unfollow repetido também é idempotente
    const unfollowAgain = await client.delete(followUrl.destroy(missionary.id)).bearerToken(token)
    unfollowAgain.assertStatus(200)
    unfollowAgain.assertBodyContains({ data: { follow: { following: false, followersCount: 0 } } })
  })

  test('missionário pode seguir outro missionário, mas não a si mesmo (422)', async ({
    client,
  }) => {
    const { user: m1, password } = await createFollowableMissionary()
    const { user: m2 } = await createFollowableMissionary()
    const token = await loginAs(client, m1, password)

    const selfFollow = await client.post(followUrl.store(m1.id)).bearerToken(token)
    selfFollow.assertStatus(422)
    selfFollow.assertBodyContains({ code: 'E_CANNOT_FOLLOW_SELF' })

    const selfUnfollow = await client.delete(followUrl.destroy(m1.id)).bearerToken(token)
    selfUnfollow.assertStatus(422)
    selfUnfollow.assertBodyContains({ code: 'E_CANNOT_FOLLOW_SELF' })

    const ok = await client.post(followUrl.store(m2.id)).bearerToken(token)
    ok.assertStatus(200)
    ok.assertBodyContains({ data: { follow: { following: true, followersCount: 1 } } })
  })

  test('ADMIN não pode seguir perfis (403 E_FOLLOW_FORBIDDEN)', async ({ client }) => {
    const { user: admin, password } = await createActiveUser(UserRole.ADMIN)
    const { user: missionary } = await createFollowableMissionary()
    const token = await loginAs(client, admin, password)

    const response = await client.post(followUrl.store(missionary.id)).bearerToken(token)
    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_FOLLOW_FORBIDDEN' })
  })

  test('recusa com 404 seguir apoiador, inexistente, não aprovado, inativo ou desativado', async ({
    client,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const { user: otherSupporter } = await createActiveUser()
    const { user: pendingUser, missionary: pendingMissionary } = await createFollowableMissionary()
    pendingMissionary.status = MissionaryStatus.PENDING_APPROVAL
    await pendingMissionary.save()

    const { user: inactiveUser } = await createFollowableMissionary()
    inactiveUser.membershipStatus = MembershipStatus.INACTIVE
    await inactiveUser.save()

    const { user: deletedUser } = await createFollowableMissionary()
    deletedUser.deletedAt = DateTime.now()
    await deletedUser.save()

    const token = await loginAs(client, supporter, password)

    for (const targetId of [
      uuidv7(),
      otherSupporter.id,
      pendingUser.id,
      inactiveUser.id,
      deletedUser.id,
    ]) {
      const res = await client.post(followUrl.store(targetId)).bearerToken(token)
      res.assertStatus(404)
      res.assertBodyContains({ code: 'E_USER_NOT_FOUND' })
    }
  })

  test('permite deixar de seguir missionário que foi desativado ou suspenso após o follow', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const { user: missionary } = await createFollowableMissionary()
    const token = await loginAs(client, supporter, password)

    const initialFollow = await client.post(followUrl.store(missionary.id)).bearerToken(token)
    initialFollow.assertStatus(200)

    missionary.deletedAt = DateTime.now()
    await missionary.save()

    const unfollow = await client.delete(followUrl.destroy(missionary.id)).bearerToken(token)
    unfollow.assertStatus(200)
    unfollow.assertBodyContains({ data: { follow: { following: false, followersCount: 0 } } })
    assert.lengthOf(await Follower.query().where('followerId', supporter.id), 0)
  })

  test('recusa UUID inválido com 422 E_VALIDATION_ERROR', async ({ client }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)

    const response = await client.post(followUrl.store('nao-e-uuid')).bearerToken(token)
    response.assertStatus(422)
    response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
  })

  test('aplica rate limit de engajamento (429 E_TOO_MANY_REQUESTS) após exceder o limite', async ({
    client,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const { user: missionary } = await createFollowableMissionary()
    const token = await loginAs(client, supporter, password)
    const rateKey = `rate_limit:engagement:user:${supporter.id}`

    await clearEngagementRateLimit(supporter.id)
    await cache.set(rateKey, String(ENGAGEMENT_RATE_LIMIT), 60)

    try {
      const blocked = await client.post(followUrl.store(missionary.id)).bearerToken(token)
      blocked.assertStatus(429)
      blocked.assertBodyContains({ code: 'E_TOO_MANY_REQUESTS' })
      blocked.assertHeader('retry-after', '60')
    } finally {
      await clearEngagementRateLimit(supporter.id)
    }
  })
})
