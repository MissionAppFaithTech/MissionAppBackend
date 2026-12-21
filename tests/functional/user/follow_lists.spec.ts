import { MissionaryStatus } from '#enums/missionary/missionary_status'
import Follower from '#models/follower'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { createTestMediaAsset, loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  createActiveUser,
  createFollowableMissionary,
  followUrl,
} from '#tests/functional/user/follow_helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

test.group('Users - followers / following lists', (group) => {
  group.each.setup(async () => {
    await clearCounterBuffers()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await clearCounterBuffers()
    }
  })

  test('ADMIN recebe 404 nas duas listas de um titular inativo', async ({ client }) => {
    const { user: admin, password } = await createActiveUser(UserRole.ADMIN)
    const token = await loginAs(client, admin, password)
    const { user } = await createFollowableMissionary()
    user.membershipStatus = MembershipStatus.INACTIVE
    await user.save()

    for (const url of [followUrl.followers, followUrl.following]) {
      const response = await client.get(url(user.id)).bearerToken(token)
      response.assertStatus(404)
      response.assertBodyContains({ code: 'E_USER_NOT_FOUND' })
    }
  })

  test('listas exigem autenticação e restringem acesso ao próprio dono ou ADMIN (RF 10.6 / 11.6)', async ({
    client,
  }) => {
    const { user: owner, password: ownerPassword } = await createFollowableMissionary()
    const { user: stranger, password: strangerPassword } = await createActiveUser()
    const { user: admin, password: adminPassword } = await createActiveUser(UserRole.ADMIN)

    const unauthFollowers = await client.get(followUrl.followers(owner.id))
    const unauthFollowing = await client.get(followUrl.following(owner.id))
    unauthFollowers.assertStatus(401)
    unauthFollowing.assertStatus(401)

    const strangerToken = await loginAs(client, stranger, strangerPassword)
    const forbiddenFollowers = await client
      .get(followUrl.followers(owner.id))
      .bearerToken(strangerToken)
    forbiddenFollowers.assertStatus(403)
    forbiddenFollowers.assertBodyContains({ code: 'E_FOLLOW_FORBIDDEN' })

    const forbiddenFollowing = await client
      .get(followUrl.following(owner.id))
      .bearerToken(strangerToken)
    forbiddenFollowing.assertStatus(403)
    forbiddenFollowing.assertBodyContains({ code: 'E_FOLLOW_FORBIDDEN' })

    const ownerToken = await loginAs(client, owner, ownerPassword)
    const ownerFollowers = await client.get(followUrl.followers(owner.id)).bearerToken(ownerToken)
    const ownerFollowing = await client.get(followUrl.following(owner.id)).bearerToken(ownerToken)
    ownerFollowers.assertStatus(200)
    ownerFollowing.assertStatus(200)
    ownerFollowers.assertHeader('cache-control', 'private, no-store')
    ownerFollowing.assertHeader('cache-control', 'private, no-store')

    const adminToken = await loginAs(client, admin, adminPassword)
    const adminFollowers = await client.get(followUrl.followers(owner.id)).bearerToken(adminToken)
    const adminFollowing = await client.get(followUrl.following(owner.id)).bearerToken(adminToken)
    adminFollowers.assertStatus(200)
    adminFollowing.assertStatus(200)

    const missing = await client.get(followUrl.followers(uuidv7())).bearerToken(adminToken)
    missing.assertStatus(404)
    missing.assertBodyContains({ code: 'E_USER_NOT_FOUND' })
  })

  test('pagina followers e following por cursor sem duplicatas e oculta perfis desativados', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password: supporterPassword } = await createActiveUser()
    const m1 = await createFollowableMissionary()
    const m2 = await createFollowableMissionary()
    const m3 = await createFollowableMissionary()
    const hidden = await createFollowableMissionary()

    const supporterToken = await loginAs(client, supporter, supporterPassword)
    for (const target of [m1, m2, m3, hidden]) {
      const followed = await client
        .post(followUrl.store(target.user.id))
        .bearerToken(supporterToken)
      followed.assertStatus(200)
    }

    // Desativa um missionário seguido — não pode aparecer em /following
    hidden.user.deletedAt = DateTime.now()
    await hidden.user.save()

    type FollowPageBody = {
      data: {
        following?: Array<{
          id: string
          username: string
          fullName: string
          followedAt: string
        }>
        followers?: Array<{ id: string }>
      }
      meta: { hasMore: boolean; nextCursor: string | null }
    }

    const page1 = await client
      .get(followUrl.following(supporter.id))
      .qs({ limit: 2 })
      .bearerToken(supporterToken)
    page1.assertStatus(200)
    const body1 = page1.body() as FollowPageBody
    const following1 = body1.data.following!
    assert.lengthOf(following1, 2)
    assert.isTrue(body1.meta.hasMore)
    assert.isString(body1.meta.nextCursor)
    // Não expõe dados sensíveis nos cards
    assert.notProperty(following1[0], 'email')
    assert.property(following1[0], 'id')
    assert.property(following1[0], 'username')
    assert.property(following1[0], 'fullName')
    assert.property(following1[0], 'followedAt')

    const page2 = await client
      .get(followUrl.following(supporter.id))
      .qs({ limit: 2, cursor: body1.meta.nextCursor })
      .bearerToken(supporterToken)
    page2.assertStatus(200)
    const body2 = page2.body() as FollowPageBody
    const following2 = body2.data.following!
    assert.lengthOf(following2, 1)
    assert.isFalse(body2.meta.hasMore)

    const listedIds = [...following1, ...following2].map((item) => item.id)
    assert.sameMembers(listedIds, [m1.user.id, m2.user.id, m3.user.id])

    // Verifica /followers do m1 (dono)
    const m1Token = await loginAs(client, m1.user, m1.password)
    const followers = await client.get(followUrl.followers(m1.user.id)).bearerToken(m1Token)
    followers.assertStatus(200)
    assert.deepEqual(
      (followers.body() as FollowPageBody).data.followers!.map((item) => item.id),
      [supporter.id]
    )
  })

  test('seguidores ocultos não ocupam vagas nem geram uma página extra', async ({ client }) => {
    const { user, password } = await createFollowableMissionary()
    const active = await createActiveUser()
    const pending = await createFollowableMissionary()
    const inactive = await createActiveUser()
    const deleted = await createActiveUser()
    pending.missionary.status = MissionaryStatus.PENDING_APPROVAL
    await pending.missionary.save()
    inactive.user.membershipStatus = MembershipStatus.INACTIVE
    await inactive.user.save()
    deleted.user.deletedAt = DateTime.now()
    await deleted.user.save()
    for (const follower of [active, inactive, pending, deleted]) {
      await Follower.create({ followerId: follower.user.id, followingId: user.id })
    }
    const response = await client
      .get(followUrl.followers(user.id))
      .qs({ limit: 1 })
      .bearerToken(await loginAs(client, user, password))
    response.assertStatus(200)
    response.assertBodyContains({ meta: { hasMore: false, nextCursor: null } })
    response.assertBodyContains({ data: { followers: [{ id: active.user.id }] } })
  })

  test('valida limites, UUID e cursores nas duas direções', async ({ client }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)
    for (const side of ['followers', 'following'] as const) {
      const read = (id: string) => client.get(followUrl[side](id)).bearerToken(token)
      const invalid = await read('invalido')
      invalid.assertStatus(422)
      for (const limit of [0, -1, 1.5, 21]) {
        const response = await read(user.id).qs({ limit })
        response.assertStatus(422)
        response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
      }
      for (const raw of [
        '?',
        JSON.stringify({ v: 'ontem', id: user.id }),
        JSON.stringify({ v: '2026-01-01T12:00:00Z', id: 'invalido' }),
      ]) {
        const cursor = Buffer.from(raw).toString('base64url')
        const response = await read(user.id).qs({ cursor })
        response.assertStatus(422)
        response.assertBodyContains({ code: 'E_INVALID_CURSOR' })
      }
      const empty = await read(user.id).qs({ limit: 20 })
      empty.assertStatus(200)
      empty.assertBody({ data: { [side]: [] }, meta: { hasMore: false, nextCursor: null } })
    }
  })

  for (const side of ['followers', 'following'] as const) {
    test(`${side} desempata vínculos e continua após remoção e inserção no topo`, async ({
      client,
      assert,
    }) => {
      const { user: owner, password } = await createFollowableMissionary()
      const first = await createFollowableMissionary()
      const second = await createFollowableMissionary()
      const latest = await createFollowableMissionary()
      const token = await loginAs(client, owner, password)
      const link = (id: string, createdAt: DateTime) =>
        Follower.create({
          followerId: side === 'followers' ? id : owner.id,
          followingId: side === 'followers' ? owner.id : id,
          createdAt,
        })
      const timestamp = DateTime.utc(2026, 1, 1)
      await link(second.user.id, timestamp)
      const newest = await link(first.user.id, timestamp)
      const read = (cursor?: string) =>
        client
          .get(followUrl[side](owner.id))
          .bearerToken(token)
          .qs({ limit: 1, ...(cursor ? { cursor } : {}) })
      const page1 = await read()
      page1.assertStatus(200)
      const body = page1.body() as { meta: { nextCursor: string; hasMore: boolean } }
      assert.isTrue(body.meta.hasMore)
      assert.isString(body.meta.nextCursor)
      const checkCard = (payload: unknown, user: typeof owner) => {
        const items = (payload as { data: Record<string, Array<{ followedAt: string }>> }).data[
          side
        ]
        assert.lengthOf(items, 1)
        const { followedAt, ...card } = items[0]
        assert.equal(DateTime.fromISO(followedAt).toMillis(), timestamp.toMillis())
        assert.deepEqual(card, {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: 'MISSIONARY',
          profilePictureUrl: null,
        })
      }
      checkCard(page1.body(), first.user)
      await newest.delete()
      await link(latest.user.id, timestamp.plus({ days: 1 }))
      const page2 = await read(body.meta.nextCursor)
      page2.assertStatus(200)
      checkCard(page2.body(), second.user)
      page2.assertBodyContains({ meta: { hasMore: false, nextCursor: null } })
    })
  }

  test('a página padrão entrega os vinte seguidores mais recentes e a foto pronta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createFollowableMissionary()
    const ids: string[] = []
    for (let i = 0; i < 21; i++) {
      const { user: follower } = await createActiveUser()
      ids.unshift(follower.id)
      await Follower.create({
        followerId: follower.id,
        followingId: user.id,
        createdAt: DateTime.utc(2026, 1, 1).plus({ minutes: i }),
      })
      if (i === 20) {
        const picture = await createTestMediaAsset(follower, MediaAssetPurpose.PROFILE_PICTURE)
        await follower.merge({ profilePictureId: picture.id }).save()
      }
    }
    const response = await client
      .get(followUrl.followers(user.id))
      .bearerToken(await loginAs(client, user, password))
    response.assertStatus(200)
    const { data, meta } = response.body() as {
      data: { followers: Array<{ id: string; profilePictureUrl: string | null }> }
      meta: { hasMore: boolean; nextCursor: string }
    }
    assert.deepEqual(
      data.followers.map((item) => item.id),
      ids.slice(0, 20)
    )
    assert.include(data.followers[0].profilePictureUrl, ids[0])
    assert.isTrue(meta.hasMore)
    assert.isString(meta.nextCursor)
  })

  test('cursor formado só por espaços não reinicia silenciosamente a lista', async ({ client }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)
    for (const url of [followUrl.followers, followUrl.following]) {
      const response = await client.get(url(user.id)).qs({ cursor: '   ' }).bearerToken(token)
      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_INVALID_CURSOR' })
      response.assertHeader('cache-control', 'private, no-store')
    }
  })

  test('ADMIN lê a direção do titular mesmo quando há vínculos recíprocos e de terceiros', async ({
    client,
    assert,
  }) => {
    const { user: admin, password } = await createActiveUser(UserRole.ADMIN)
    const token = await loginAs(client, admin, password)
    const { user: owner } = await createFollowableMissionary()
    const { user: peer } = await createFollowableMissionary()
    const { user: target } = await createFollowableMissionary()
    const { user: supporter } = await createActiveUser()
    await Follower.createMany([
      { followerId: owner.id, followingId: peer.id },
      { followerId: peer.id, followingId: owner.id },
      { followerId: supporter.id, followingId: owner.id },
      { followerId: owner.id, followingId: target.id },
      { followerId: supporter.id, followingId: target.id },
    ])
    for (const side of ['followers', 'following'] as const) {
      const response = await client.get(followUrl[side](owner.id)).bearerToken(token)
      response.assertStatus(200)
      const { data } = response.body() as { data: Record<string, Array<{ id: string }>> }
      assert.sameMembers(
        data[side].map((item) => item.id),
        side === 'followers' ? [peer.id, supporter.id] : [peer.id, target.id]
      )
    }
  })

  test('reavalia a aprovação entre páginas e aceita mudar o limite', async ({ client, assert }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)
    const oldest = await createFollowableMissionary()
    const middle = await createFollowableMissionary()
    const hidden = await createFollowableMissionary()
    const recent = await createFollowableMissionary()
    for (const [i, target] of [oldest, middle, hidden, recent].entries()) {
      await Follower.create({
        followerId: user.id,
        followingId: target.user.id,
        createdAt: DateTime.utc(2026, 2, 1).plus({ seconds: i }),
      })
    }
    const read = () => client.get(followUrl.following(user.id)).bearerToken(token)
    const first = await read().qs({ limit: 1 })
    first.assertStatus(200)
    first.assertBodyContains({
      data: { following: [{ id: recent.user.id }] },
      meta: { hasMore: true },
    })
    const {
      meta: { nextCursor },
    } = first.body() as { meta: { nextCursor: string } }
    await hidden.missionary.merge({ status: MissionaryStatus.PENDING_APPROVAL }).save()
    const last = await read().qs({ cursor: nextCursor, limit: 2 })
    last.assertStatus(200)
    const { data } = last.body() as { data: { following: Array<{ id: string }> } }
    assert.deepEqual(
      data.following.map((item) => item.id),
      [middle.user.id, oldest.user.id]
    )
    last.assertBodyContains({ meta: { hasMore: false, nextCursor: null } })
  })

  test('terceiro não descobre se o titular foi excluído ou se o identificador existe', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)
    const { user: owner } = await createFollowableMissionary()
    for (const side of ['followers', 'following'] as const) {
      const read = (id: string) => client.get(followUrl[side](id)).bearerToken(token)
      const unknown = await read(uuidv7())
      unknown.assertStatus(403)
      unknown.assertBodyContains({ code: 'E_FOLLOW_FORBIDDEN' })
      unknown.assertHeader('cache-control', 'private, no-store')
      for (const deletedAt of [null, DateTime.now()]) {
        await owner.merge({ deletedAt }).save()
        const response = await read(owner.id)
        response.assertStatus(403)
        assert.deepEqual(response.body(), unknown.body())
      }
    }
  })
})
