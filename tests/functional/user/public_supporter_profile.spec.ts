import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import { expectStatus, withPaceLimit } from '#tests/functional/rate_limit/helpers'
import { createTestMediaAsset, loginAs } from '#tests/functional/media_asset/helpers'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { DateTime } from 'luxon'
import FaithCommunity from '#models/faith_community'
import Follower from '#models/follower'
import {
  createActiveUser,
  createFollowableMissionary,
  followUrl,
} from '#tests/functional/user/follow_helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'

const profileUrl = (username: string) =>
  router.builder().params({ username }).make('v1.public.supporters.show')!

test.group('Perfil público do apoiador', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('visitante vê só os campos públicos e o nome da comunidade vinculada', async ({
    client,
    assert,
  }) => {
    const { user } = await createActiveUser()
    const community = await FaithCommunity.create({
      name: `Comunidade ${uuidv7()}`,
      phoneNumber: '+5511988887777',
      userId: user.id,
    })
    user.merge({ faithCommunityId: community.id, biography: 'Apoio missões.' })
    await user.save()
    const response = await client.get(profileUrl(user.username.toUpperCase()))
    response.assertStatus(200)
    assert.deepEqual(response.body(), {
      data: {
        supporter: {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: 'SUPPORTER',
          biography: 'Apoio missões.',
          profilePictureUrl: null,
          faithCommunity: { name: community.name },
        },
      },
    })
    response.assertHeader('cache-control', 'public, max-age=30, stale-while-revalidate=60')
    assert.include(response.header('vary'), 'Authorization')
  })

  test('não distingue contas indisponíveis, outros papéis e usernames ausentes', async ({
    client,
    assert,
  }) => {
    const { user } = await createActiveUser()
    const missing = await client.get(profileUrl('x_' + uuidv7().slice(-12)))
    missing.assertStatus(404)
    missing.assertBodyContains({ code: 'E_SUPPORTER_PROFILE_NOT_FOUND' })
    for (const change of [
      { role: UserRole.ADMIN },
      { role: UserRole.MISSIONARY },
      { role: UserRole.SUPPORTER, membershipStatus: MembershipStatus.PENDING_EMAIL },
      { membershipStatus: MembershipStatus.INACTIVE },
      { membershipStatus: MembershipStatus.ACTIVE, deletedAt: DateTime.now() },
    ]) {
      await user.merge(change).save()
      const response = await client.get(profileUrl(user.username))
      response.assertStatus(404)
      response.assertHeader('cache-control', 'no-store')
      assert.deepEqual(response.body(), missing.body())
    }
    const invalid = await client.get(profileUrl('a!'))
    invalid.assertStatus(422)
    invalid.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
    invalid.assertHeader('cache-control', 'no-store')
  })

  test('perfil logado é privado e só traz URL de foto pronta', async ({ client, assert }) => {
    const { user, password } = await createActiveUser()
    const token = await loginAs(client, user, password)
    const picture = await createTestMediaAsset(user, MediaAssetPurpose.PROFILE_PICTURE)
    user.profilePictureId = picture.id
    await user.save()
    const read = () => client.get(profileUrl(user.username)).bearerToken(token)
    const ready = await read()
    ready.assertStatus(200)
    ready.assertHeader('cache-control', 'private, no-store')
    ready.assertBodyContains({ data: { supporter: { biography: null, faithCommunity: null } } })
    assert.include(JSON.stringify(ready.body()), picture.fileKey)
    for (const status of [MediaAssetStatus.PROCESSING, MediaAssetStatus.FAILED]) {
      await picture.merge({ status }).save()
      const response = await read()
      response.assertStatus(200)
      response.assertBodyContains({ data: { supporter: { profilePictureUrl: null } } })
    }
  })

  test('compartilha o limite anônimo de perfis públicos e não armazena o 429', async ({
    client,
  }) => {
    const ip = uniqueClientIp()
    const visit = () => client.get(profileUrl('apoiador')).header('X-Forwarded-For', ip)

    await withPaceLimit('public_profile', 1, async () => {
      await expectStatus(visit(), 404)

      const response = await visit()
      response.assertStatus(429)
      response.assertHeader('cache-control', 'no-store')
      response.assertBodyContains({ code: 'E_TOO_MANY_REQUESTS' })
    })
  })

  test('o cartão leva ao perfil do apoiador e ambos deixam de aparecer quando a conta é desativada', async ({
    client,
    assert,
  }) => {
    const { user: owner, password } = await createFollowableMissionary()
    const token = await loginAs(client, owner, password)
    const { user } = await createActiveUser()
    const picture = await createTestMediaAsset(user, MediaAssetPurpose.PROFILE_PICTURE)
    await user.merge({ profilePictureId: picture.id }).save()
    await Follower.create({ followerId: user.id, followingId: owner.id })
    const read = () => client.get(followUrl.followers(owner.id)).bearerToken(token)
    const list = await read()
    list.assertStatus(200)
    const {
      data: {
        followers: [card],
      },
    } = list.body() as {
      data: { followers: Array<{ username: string; profilePictureUrl: string }> }
    }
    assert.equal(card.username, user.username)
    assert.include(card.profilePictureUrl, picture.fileKey)
    const profile = await client.get(profileUrl(card.username))
    profile.assertStatus(200)
    profile.assertBodyContains({
      data: {
        supporter: {
          id: user.id,
          username: user.username,
          role: 'SUPPORTER',
          profilePictureUrl: card.profilePictureUrl,
        },
      },
    })
    await user.merge({ membershipStatus: MembershipStatus.INACTIVE }).save()
    const refreshed = await read()
    refreshed.assertStatus(200)
    refreshed.assertBody({ data: { followers: [] }, meta: { hasMore: false, nextCursor: null } })
    const unavailable = await client.get(profileUrl(card.username))
    unavailable.assertStatus(404)
    unavailable.assertBodyContains({ code: 'E_SUPPORTER_PROFILE_NOT_FOUND' })
  })
})
