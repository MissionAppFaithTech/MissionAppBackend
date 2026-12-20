import { UserRole } from '#enums/user/user_role'
import { loginAs } from '#tests/functional/media_asset/helpers'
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
})
