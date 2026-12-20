import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { UserRole } from '#enums/user/user_role'
import Follower from '#models/follower'
import Like from '#models/like'
import Post from '#models/post'
import cache from '#services/shared/cache/cache'
import { loginAs } from '#tests/functional/media_asset/helpers'
import {
  clearCounterBuffers,
  clearEngagementRateLimit,
  createActiveUser,
  createFollowableMissionary,
  ENGAGEMENT_RATE_LIMIT,
  pendingDelta,
} from '#tests/functional/user/follow_helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

const likeUrl = {
  store: (id: string) => router.builder().params({ id }).make('v1.post_likes.store')!,
  destroy: (id: string) => router.builder().params({ id }).make('v1.post_likes.destroy')!,
}

test.group('Posts - likes', (group) => {
  group.each.setup(async () => {
    await clearCounterBuffers()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await clearCounterBuffers()
    }
  })

  test('exige autenticação para curtir e descurtir', async ({ client }) => {
    const id = uuidv7()
    const postRes = await client.post(likeUrl.store(id))
    const deleteRes = await client.delete(likeUrl.destroy(id))
    postRes.assertStatus(401)
    deleteRes.assertStatus(401)
  })

  test('qualquer usuário autenticado (apoiador, missionário e ADMIN) curte e descurte com idempotência', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password: supporterPassword } = await createActiveUser()
    const { user: admin, password: adminPassword } = await createActiveUser(UserRole.ADMIN)
    const {
      user: author,
      password: authorPassword,
      missionary,
    } = await createFollowableMissionary()
    const post = await Post.create({
      missionaryId: missionary.id,
      content: 'Atualização do campo missionário',
      slug: uuidv7(),
    })

    const supporterToken = await loginAs(client, supporter, supporterPassword)
    const adminToken = await loginAs(client, admin, adminPassword)
    const authorToken = await loginAs(client, author, authorPassword)

    const like1 = await client.post(likeUrl.store(post.id)).bearerToken(supporterToken)
    like1.assertStatus(200)
    like1.assertBodyContains({ data: { like: { liked: true, likesCount: 1 } } })

    // Repetição é idempotente
    const again = await client.post(likeUrl.store(post.id)).bearerToken(supporterToken)
    again.assertStatus(200)
    again.assertBodyContains({ data: { like: { liked: true, likesCount: 1 } } })
    assert.lengthOf(await Like.query().where('postId', post.id), 1)
    assert.equal(await pendingDelta('postLikes', post.id), 1)

    // ADMIN e o próprio missionário também podem curtir (RF 8.4)
    const adminLike = await client.post(likeUrl.store(post.id)).bearerToken(adminToken)
    adminLike.assertStatus(200)
    adminLike.assertBodyContains({ data: { like: { liked: true, likesCount: 2 } } })

    const authorLike = await client.post(likeUrl.store(post.id)).bearerToken(authorToken)
    authorLike.assertStatus(200)
    authorLike.assertBodyContains({ data: { like: { liked: true, likesCount: 3 } } })

    // Descurtir decrementa uma única vez
    const unlike = await client.delete(likeUrl.destroy(post.id)).bearerToken(supporterToken)
    unlike.assertStatus(200)
    unlike.assertBodyContains({ data: { like: { liked: false, likesCount: 2 } } })

    const unlikeAgain = await client.delete(likeUrl.destroy(post.id)).bearerToken(supporterToken)
    unlikeAgain.assertStatus(200)
    unlikeAgain.assertBodyContains({ data: { like: { liked: false, likesCount: 2 } } })
    assert.equal(await pendingDelta('postLikes', post.id), 2)
  })

  test('expõe likesCount e isLiked em /posts, /posts/:id, POST/PATCH /posts e /feed', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password: supporterPassword } = await createActiveUser()
    const { user: other, password: otherPassword } = await createActiveUser()
    const {
      user: author,
      password: authorPassword,
      missionary,
    } = await createFollowableMissionary()

    await Follower.create({ followerId: supporter.id, followingId: author.id })
    await Follower.create({ followerId: other.id, followingId: author.id })

    const authorToken = await loginAs(client, author, authorPassword)
    const supporterToken = await loginAs(client, supporter, supporterPassword)
    const otherToken = await loginAs(client, other, otherPassword)

    // POST /posts já nasce com likesCount 0 e isLiked false
    const created = await client
      .post(router.builder().make('v1.posts.store')!)
      .bearerToken(authorToken)
      .json({ content: 'Primeira postagem do trimestre' })
    created.assertStatus(200)
    created.assertBodyContains({ data: { post: { likesCount: 0, isLiked: false } } })
    const postId = (created.body() as { data: { post: { id: string } } }).data.post.id

    const liked = await client.post(likeUrl.store(postId)).bearerToken(supporterToken)
    liked.assertStatus(200)

    // GET /posts/:id reflete o estado de quem está vendo
    const showForSupporter = await client
      .get(router.builder().params({ id: postId }).make('v1.posts.show')!)
      .bearerToken(supporterToken)
    showForSupporter.assertStatus(200)
    showForSupporter.assertBodyContains({ data: { post: { likesCount: 1, isLiked: true } } })

    const showForOther = await client
      .get(router.builder().params({ id: postId }).make('v1.posts.show')!)
      .bearerToken(otherToken)
    showForOther.assertStatus(200)
    showForOther.assertBodyContains({ data: { post: { likesCount: 1, isLiked: false } } })

    // GET /posts (listagem)
    const listForSupporter = await client
      .get(router.builder().make('v1.posts.index')!)
      .qs({ missionaryId: missionary.id })
      .bearerToken(supporterToken)
    listForSupporter.assertStatus(200)
    const listBody = listForSupporter.body() as {
      data: { posts: Array<{ likesCount: number; isLiked: boolean }> }
    }
    assert.equal(listBody.data.posts[0].likesCount, 1)
    assert.isTrue(listBody.data.posts[0].isLiked)

    // PATCH /posts/:id preserva likesCount e isLiked
    const updated = await client
      .patch(router.builder().params({ id: postId }).make('v1.posts.update')!)
      .bearerToken(authorToken)
      .json({ content: 'Postagem editada' })
    updated.assertStatus(200)
    updated.assertBodyContains({ data: { post: { likesCount: 1, isLiked: false } } })

    // GET /feed inclui likesCount e isLiked por visualizador
    const feedForSupporter = await client
      .get(router.builder().make('v1.feeds.index')!)
      .bearerToken(supporterToken)
    feedForSupporter.assertStatus(200)
    const feedSupporterBody = feedForSupporter.body() as {
      data: { posts: Array<{ likesCount: number; isLiked: boolean }> }
    }
    assert.equal(feedSupporterBody.data.posts[0].likesCount, 1)
    assert.isTrue(feedSupporterBody.data.posts[0].isLiked)

    const feedForOther = await client
      .get(router.builder().make('v1.feeds.index')!)
      .bearerToken(otherToken)
    feedForOther.assertStatus(200)
    const feedOtherBody = feedForOther.body() as {
      data: { posts: Array<{ likesCount: number; isLiked: boolean }> }
    }
    assert.equal(feedOtherBody.data.posts[0].likesCount, 1)
    assert.isFalse(feedOtherBody.data.posts[0].isLiked)
  })

  test('recusa curtir post inexistente ou de missionário desativado (404), mas permite descurtir se o post existir', async ({
    client,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const { user: author, missionary } = await createFollowableMissionary()
    const post = await Post.create({
      missionaryId: missionary.id,
      content: 'Postagem antes de desativar',
      slug: uuidv7(),
    })
    const token = await loginAs(client, supporter, password)

    // Post inexistente -> 404 em POST e DELETE
    const missingLike = await client.post(likeUrl.store(uuidv7())).bearerToken(token)
    missingLike.assertStatus(404)
    missingLike.assertBodyContains({ code: 'E_POST_NOT_FOUND' })

    const missingUnlike = await client.delete(likeUrl.destroy(uuidv7())).bearerToken(token)
    missingUnlike.assertStatus(404)
    missingUnlike.assertBodyContains({ code: 'E_POST_NOT_FOUND' })

    // Curte antes de desativar o autor
    const initialLike = await client.post(likeUrl.store(post.id)).bearerToken(token)
    initialLike.assertStatus(200)

    author.deletedAt = DateTime.now()
    await author.save()

    // Novo like é recusado com 404
    const deactivatedLike = await client.post(likeUrl.store(post.id)).bearerToken(token)
    deactivatedLike.assertStatus(404)
    deactivatedLike.assertBodyContains({ code: 'E_POST_NOT_FOUND' })

    // Descurtir continua permitido para limpar o vínculo
    const deactivatedUnlike = await client.delete(likeUrl.destroy(post.id)).bearerToken(token)
    deactivatedUnlike.assertStatus(200)
    deactivatedUnlike.assertBodyContains({ data: { like: { liked: false, likesCount: 0 } } })
  })

  test('descurte o post de um perfil que voltou para análise, mas não curte de novo (404)', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password } = await createActiveUser()
    const author = await createFollowableMissionary()
    const post = await Post.create({
      missionaryId: author.missionary.id,
      content: 'Postagem de perfil público',
      slug: uuidv7(),
    })
    const token = await loginAs(client, supporter, password)

    const initialLike = await client.post(likeUrl.store(post.id)).bearerToken(token)
    initialLike.assertStatus(200)

    // O perfil deixa de ser público depois da curtida
    author.missionary.status = MissionaryStatus.PENDING_APPROVAL
    await author.missionary.save()

    const hiddenLike = await client.post(likeUrl.store(post.id)).bearerToken(token)
    hiddenLike.assertStatus(404)
    hiddenLike.assertBodyContains({ code: 'E_POST_NOT_FOUND' })

    const unlike = await client.delete(likeUrl.destroy(post.id)).bearerToken(token)
    unlike.assertStatus(200)
    unlike.assertBodyContains({ data: { like: { liked: false, likesCount: 0 } } })
    assert.lengthOf(await Like.query().where('postId', post.id), 0)
  })

  test('curtir segue a visibilidade da leitura: perfil em análise só para dono e admin', async ({
    client,
    assert,
  }) => {
    const { user: supporter, password: supporterPassword } = await createActiveUser()
    const { user: admin, password: adminPassword } = await createActiveUser(UserRole.ADMIN)
    const approved = await createFollowableMissionary()
    const pending = await createFollowableMissionary()
    pending.missionary.status = MissionaryStatus.PENDING_APPROVAL
    await pending.missionary.save()
    const approvedPost = await Post.create({
      missionaryId: approved.missionary.id,
      content: 'Perfil público',
      slug: uuidv7(),
    })
    const pendingPost = await Post.create({
      missionaryId: pending.missionary.id,
      content: 'Perfil em análise',
      slug: uuidv7(),
    })
    const supporterToken = await loginAs(client, supporter, supporterPassword)
    const adminToken = await loginAs(client, admin, adminPassword)
    const ownerToken = await loginAs(client, pending.user, pending.password)

    // Apoiador curte o post de perfil público
    const approvedLike = await client
      .post(likeUrl.store(approvedPost.id))
      .bearerToken(supporterToken)
    approvedLike.assertStatus(200)
    approvedLike.assertBodyContains({ data: { like: { liked: true, likesCount: 1 } } })

    // ...mas não vê, logo não curte, o de perfil em análise; descurtir é idempotente
    const hiddenLike = await client.post(likeUrl.store(pendingPost.id)).bearerToken(supporterToken)
    hiddenLike.assertStatus(404)
    hiddenLike.assertBodyContains({ code: 'E_POST_NOT_FOUND' })
    const hiddenUnlike = await client
      .delete(likeUrl.destroy(pendingPost.id))
      .bearerToken(supporterToken)
    hiddenUnlike.assertStatus(200)
    hiddenUnlike.assertBodyContains({ data: { like: { liked: false, likesCount: 0 } } })
    assert.lengthOf(await Like.query().where('postId', pendingPost.id), 0)

    // O dono curte o próprio post antes da aprovação, e o admin também
    const ownerLike = await client.post(likeUrl.store(pendingPost.id)).bearerToken(ownerToken)
    ownerLike.assertStatus(200)
    const adminLike = await client.post(likeUrl.store(pendingPost.id)).bearerToken(adminToken)
    adminLike.assertStatus(200)
    adminLike.assertBodyContains({ data: { like: { liked: true, likesCount: 2 } } })
    const ownerUnlike = await client.delete(likeUrl.destroy(pendingPost.id)).bearerToken(ownerToken)
    ownerUnlike.assertStatus(200)
    ownerUnlike.assertBodyContains({ data: { like: { liked: false, likesCount: 1 } } })
  })

  test('aplica engagementRateLimit (429) nas escritas de like', async ({ client }) => {
    const { user: supporter, password } = await createActiveUser()
    const { missionary } = await createFollowableMissionary()
    const post = await Post.create({ missionaryId: missionary.id, content: 'x', slug: uuidv7() })
    const token = await loginAs(client, supporter, password)

    await clearEngagementRateLimit(supporter.id)
    await cache.set(`rate_limit:engagement:user:${supporter.id}`, String(ENGAGEMENT_RATE_LIMIT), 60)

    try {
      const blocked = await client.post(likeUrl.store(post.id)).bearerToken(token)
      blocked.assertStatus(429)
      blocked.assertBodyContains({ code: 'E_TOO_MANY_REQUESTS' })
    } finally {
      await clearEngagementRateLimit(supporter.id)
    }
  })
})
