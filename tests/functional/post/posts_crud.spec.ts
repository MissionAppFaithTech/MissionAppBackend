import { MembershipStatus } from '#enums/user/membership_status'
import { POST_IMAGES_PER_MISSIONARY_LIMIT } from '#constants/post'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { UserRole } from '#enums/user/user_role'
import Post from '#models/post'
import PostImage from '#models/post_image'
import type User from '#models/user'
import cache from '#services/shared/cache/cache'
import { PublicReadCache } from '#services/shared/cache/public_read_cache'
import { createTestUser } from '#tests/functional/auth/helpers'
import {
  assertNoStorageInternals,
  createImageAssetIds,
  createTestMediaAsset,
  loginAs,
  queuedDiscardIds,
  seedPostImages,
} from '#tests/functional/media_asset/helpers'
import type { ApiBody } from '#tests/functional/media_asset/helpers'
import { createActiveMissionary, createActiveSupporter } from '#tests/functional/follower/helpers'
import { createMissionaryTestUser } from '#tests/functional/missionary/helpers'
import { clearCounterBuffers } from '#tests/functional/user/follow_helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

const url = {
  index: () => router.builder().make('v1.posts.index')!,
  store: () => router.builder().make('v1.posts.store')!,
  show: (id: string) => router.builder().params({ id }).make('v1.posts.show')!,
  update: (id: string) => router.builder().params({ id }).make('v1.posts.update')!,
  destroy: (id: string) => router.builder().params({ id }).make('v1.posts.destroy')!,
}

const likeUrl = {
  store: (id: string) => router.builder().params({ id }).make('v1.post_likes.store')!,
}

async function missionaryImageIds(missionaryId: string): Promise<string[]> {
  const images = await PostImage.query()
    .join('posts', 'posts.id', 'post_images.post_id')
    .where('posts.missionary_id', missionaryId)
    .select('post_images.*')
  return images.map((image) => image.imageAssetId)
}

test.group('Posts - CRUD', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('cria, detalha, atualiza e remove postagem com imagens', async ({ client, assert }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const [first, second, third] = await createImageAssetIds(user, 3)

    const store = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Notícias do campo missionário', imageAssetIds: [first, second] })

    store.assertStatus(200)
    const stored = (store.body() as ApiBody).data.post
    assert.equal(stored.missionaryId, missionary.id)
    assert.match(stored.slug, /^noticias-do-campo-missionario-[0-9a-f]{8}$/)
    assert.deepEqual(
      stored.images.map((image: any) => image.imageAssetId),
      [first, second]
    )
    assert.isString(stored.images[0].image.url)
    assertNoStorageInternals(assert, stored.images[0].image)

    const show = await client.get(url.show(stored.id)).bearerToken(token)
    show.assertStatus(200)
    assert.equal((show.body() as ApiBody).data.post.content, 'Notícias do campo missionário')

    const update = await client
      .patch(url.update(stored.id))
      .bearerToken(token)
      .json({ content: 'Atualização', imageAssetIds: [third, first] })

    update.assertStatus(200)
    const updated = (update.body() as ApiBody).data.post
    assert.equal(updated.content, 'Atualização')
    assert.deepEqual(
      updated.images.map((image: any) => image.imageAssetId),
      [third, first]
    )
    // NOTE: a imagem retirada do post é descartada (arquivo e registro)
    assert.include(await queuedDiscardIds(), second)

    const destroy = await client.delete(url.destroy(stored.id)).bearerToken(token)

    destroy.assertStatus(200)
    assert.isNull(await Post.find(stored.id))
    assert.lengthOf(await PostImage.query().where('postId', stored.id), 0)
    assert.includeMembers(await queuedDiscardIds(), [third, first])
  })

  test('cria postagem só com legenda, sem imagens', async ({ client, assert }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)

    const store = await client.post(url.store()).bearerToken(token).json({ content: 'Só texto' })

    store.assertStatus(200)
    assert.deepEqual((store.body() as ApiBody).data.post.images, [])
  })

  test('exige legenda e no máximo 3 imagens distintas (RF 8.1): {label}')
    .with([
      { label: 'sem legenda', body: { imageAssetIds: [] as string[] }, images: 1 },
      { label: 'legenda só com espaços', body: { content: '   ' }, images: 1 },
      { label: '4 imagens', images: 4 },
      { label: 'imagem repetida', images: 1, duplicate: true },
      { label: 'link inválido', body: { content: 'Post', highlightLink: 'não é url' }, images: 1 },
    ])
    .run(async ({ client, assert }, row) => {
      const { user, password } = await createMissionaryTestUser()
      const token = await loginAs(client, user, password)
      const ids = await createImageAssetIds(user, row.images)
      const body = row.body ?? {
        content: 'Post',
        imageAssetIds: row.duplicate ? [ids[0], ids[0]] : ids,
      }

      const response = await client.post(url.store()).bearerToken(token).json(body)

      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
      assert.lengthOf(await Post.query().where('content', 'Post'), 0)
    })

  test('recusa imagem que não pode ser anexada: {label}')
    .with([
      { label: 'de outro usuário', otherOwner: true },
      { label: 'upload pendente', status: MediaAssetStatus.PENDING_UPLOAD },
      { label: 'com falha', status: MediaAssetStatus.FAILED },
      { label: 'capa de projeto', purpose: MediaAssetPurpose.IMPACT_PROJECT_COVER },
    ])
    .run(async ({ client }, row) => {
      const { user, password } = await createMissionaryTestUser()
      const { user: other } = await createTestUser()
      const token = await loginAs(client, user, password)
      const asset = await createTestMediaAsset(
        row.otherOwner ? other : user,
        row.purpose ?? MediaAssetPurpose.POST_IMAGE,
        row.status ?? MediaAssetStatus.READY
      )

      const response = await client
        .post(url.store())
        .bearerToken(token)
        .json({ content: 'Post', imageAssetIds: [asset.id] })

      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_MEDIA_ASSET_NOT_ATTACHABLE' })
    })

  test('recusa imagem já vinculada a outra postagem', async ({ client }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const [image] = await createImageAssetIds(user, 1)

    for (const expectedStatus of [200, 422]) {
      const response = await client
        .post(url.store())
        .bearerToken(token)
        .json({ content: 'Post', imageAssetIds: [image] })

      response.assertStatus(expectedStatus)
    }
  })
})

test.group('Posts - limite de 50 imagens por missionário (RF 8.2)', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('sem confirmação responde 409 e não grava nada', async ({ client, assert }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    await seedPostImages(user, missionary, POST_IMAGES_PER_MISSIONARY_LIMIT)
    const newImages = await createImageAssetIds(user, 2)

    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Post novo', imageAssetIds: newImages })

    response.assertStatus(409)
    response.assertBodyContains({ code: 'E_POST_IMAGE_LIMIT_REACHED' })
    assert.match((response.body() as { message: string }).message, /substituir as 2 mais antigas/)
    assert.lengthOf(await Post.query().where('content', 'Post novo'), 0)
    assert.lengthOf(await missionaryImageIds(missionary.id), POST_IMAGES_PER_MISSIONARY_LIMIT)
  })

  test('com confirmação substitui as imagens mais antigas', async ({ client, assert }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const seeded = await seedPostImages(user, missionary, POST_IMAGES_PER_MISSIONARY_LIMIT)
    const newImages = await createImageAssetIds(user, 2)

    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Post novo', imageAssetIds: newImages, replaceOldestImages: true })

    response.assertStatus(200)
    const remaining = await missionaryImageIds(missionary.id)
    assert.lengthOf(remaining, POST_IMAGES_PER_MISSIONARY_LIMIT)
    assert.includeMembers(remaining, newImages)
    // NOTE: saem as do post mais antigo; no mesmo lote, as últimas da galeria
    const evicted = seeded.filter((id) => !remaining.includes(id))
    assert.lengthOf(evicted, 2)
    assert.includeMembers(seeded.slice(0, 3), evicted)
    assert.includeMembers(await queuedDiscardIds(), evicted)
  })

  test('abaixo do limite não pede confirmação', async ({ client }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    await seedPostImages(user, missionary, POST_IMAGES_PER_MISSIONARY_LIMIT - 3)
    const newImages = await createImageAssetIds(user, 3)

    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Cabe exatamente', imageAssetIds: newImages })

    response.assertStatus(200)
  })

  test('a edição que passa do limite também pede confirmação e não altera o post', async ({
    client,
    assert,
  }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    await seedPostImages(user, missionary, POST_IMAGES_PER_MISSIONARY_LIMIT - 1)
    const store = await client.post(url.store()).bearerToken(token).json({ content: 'Original' })
    const postId = (store.body() as ApiBody).data.post.id as string
    const newImages = await createImageAssetIds(user, 2)

    const update = await client
      .patch(url.update(postId))
      .bearerToken(token)
      .json({ content: 'Editado', imageAssetIds: newImages })

    update.assertStatus(409)
    update.assertBodyContains({ code: 'E_POST_IMAGE_LIMIT_REACHED' })
    const unchanged = await Post.findOrFail(postId)
    assert.equal(unchanged.content, 'Original')

    const confirmed = await client
      .patch(url.update(postId))
      .bearerToken(token)
      .json({ content: 'Editado', imageAssetIds: newImages, replaceOldestImages: true })

    confirmed.assertStatus(200)
    assert.lengthOf(await missionaryImageIds(missionary.id), POST_IMAGES_PER_MISSIONARY_LIMIT)
  })
})

test.group('Posts - listagem por cursor (ADR-0033)', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('pagina do mais recente ao mais antigo, filtrando por missionário', async ({
    client,
    assert,
  }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const { user: otherUser, password: otherPassword } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const otherToken = await loginAs(client, otherUser, otherPassword)

    for (const content of ['Primeiro', 'Segundo', 'Terceiro']) {
      await client.post(url.store()).bearerToken(token).json({ content })
    }
    await client.post(url.store()).bearerToken(otherToken).json({ content: 'De outro' })

    const first = await client
      .get(url.index())
      .qs({ missionaryId: missionary.id, limit: 2 })
      .bearerToken(token)

    first.assertStatus(200)
    const firstBody = first.body() as ApiBody
    assert.deepEqual(
      firstBody.data.posts.map((post: any) => post.content),
      ['Terceiro', 'Segundo']
    )
    assert.isTrue(firstBody.meta!.hasMore)
    assert.isString(firstBody.meta!.nextCursor)

    const second = await client
      .get(url.index())
      .qs({ missionaryId: missionary.id, limit: 2, cursor: firstBody.meta!.nextCursor })
      .bearerToken(token)

    const secondBody = second.body() as ApiBody
    assert.deepEqual(
      secondBody.data.posts.map((post: any) => post.content),
      ['Primeiro']
    )
    assert.deepEqual(secondBody.meta, { nextCursor: null, hasMore: false })
  })

  test('recusa {label} inválido')
    .with([
      { label: 'cursor', qs: { cursor: 'nao-e-um-cursor' }, code: 'E_INVALID_CURSOR' },
      { label: 'limite', qs: { limit: 21 }, code: 'E_VALIDATION_ERROR' },
    ])
    .run(async ({ client }, row) => {
      const { user, password } = await createMissionaryTestUser()
      const token = await loginAs(client, user, password)

      const response = await client.get(url.index()).qs(row.qs).bearerToken(token)

      response.assertStatus(422)
      response.assertBodyContains({ code: row.code })
    })
})

test.group('Posts - permissões', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('outro missionário não edita nem remove a postagem', async ({ client, assert }) => {
    const { user, password } = await createMissionaryTestUser()
    const ownerToken = await loginAs(client, user, password)
    const store = await client.post(url.store()).bearerToken(ownerToken).json({ content: 'Meu' })
    const postId = (store.body() as ApiBody).data.post.id as string

    const { user: other, password: otherPassword } = await createMissionaryTestUser()
    const otherToken = await loginAs(client, other, otherPassword)

    const update = await client
      .patch(url.update(postId))
      .bearerToken(otherToken)
      .json({ content: 'Invadido' })
    update.assertStatus(403)
    update.assertBodyContains({ code: 'E_POST_FORBIDDEN' })

    const destroy = await client.delete(url.destroy(postId)).bearerToken(otherToken)
    destroy.assertStatus(403)
    const untouched = await Post.findOrFail(postId)
    assert.equal(untouched.content, 'Meu')
  })

  test('apoiador não cria postagem', async ({ client }) => {
    const { user, password } = await createTestUser()
    const token = await loginAs(client, user, password)

    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Tentativa' })

    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_MISSIONARY_PROFILE_FORBIDDEN' })
  })

  test('admin cria postagem para um missionário informado e edita a dele', async ({
    client,
    assert,
  }) => {
    const { missionary } = await createMissionaryTestUser()
    const { user: admin, password } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const token = await loginAs(client, admin, password)

    const withoutTarget = await client.post(url.store()).bearerToken(token).json({ content: 'X' })
    withoutTarget.assertStatus(403)

    const store = await client
      .post(url.store())
      .bearerToken(token)
      .json({ content: 'Pelo admin', missionaryId: missionary.id })
    store.assertStatus(200)
    const postId = (store.body() as ApiBody).data.post.id as string
    const created = await Post.findOrFail(postId)
    assert.equal(created.missionaryId, missionary.id)

    const update = await client
      .patch(url.update(postId))
      .bearerToken(token)
      .json({ content: 'Corrigido pelo admin' })
    update.assertStatus(200)
  })

  test('responde 404 para postagem inexistente', async ({ client }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const missingId = '01900000-0000-7000-8000-000000000000'

    const show = await client.get(url.show(missingId)).bearerToken(token)
    const update = await client
      .patch(url.update(missingId))
      .bearerToken(token)
      .json({ content: 'X' })
    const destroy = await client.delete(url.destroy(missingId)).bearerToken(token)

    for (const response of [show, update, destroy]) {
      response.assertStatus(404)
      response.assertBodyContains({ code: 'E_POST_NOT_FOUND' })
    }
  })

  test('escrita exige login: criar, editar e remover respondem 401 sem token', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const store = await client.post(url.store()).bearerToken(token).json({ content: 'Meu' })
    const postId = (store.body() as ApiBody).data.post.id as string

    const created401 = await client.post(url.store()).json({ content: 'Anônimo' })
    const updated401 = await client.patch(url.update(postId)).json({ content: 'Anônimo' })
    const removed401 = await client.delete(url.destroy(postId))

    created401.assertStatus(401)
    updated401.assertStatus(401)
    removed401.assertStatus(401)
    const untouched = await Post.findOrFail(postId)
    assert.equal(untouched.content, 'Meu')
  })
})

test.group('Posts - leitura pública (RF 1.4 / RF 24.3)', (group) => {
  group.each.setup(async () => {
    await clearCounterBuffers()
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await clearCounterBuffers()
    }
  })

  async function createPost(
    client: Parameters<typeof loginAs>[0],
    owner: { user: User; password: string },
    content: string
  ) {
    const token = await loginAs(client, owner.user, owner.password)
    const response = await client.post(url.store()).bearerToken(token).json({ content })
    response.assertStatus(200)
    return { token, id: (response.body() as ApiBody).data.post.id as string }
  }

  function contentsOf(response: { body(): unknown }): string[] {
    return (response.body() as ApiBody).data.posts.map((post: any) => post.content)
  }

  test('o visitante anônimo lista pelo username só as postagens do perfil público', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const other = await createActiveMissionary()
    await createPost(client, owner, 'Primeira do dono')
    await createPost(client, owner, 'Segunda do dono')
    await createPost(client, other, 'De outro missionário')

    const response = await client
      .get(url.index())
      .qs({ username: owner.user.username.toUpperCase() })

    response.assertStatus(200)
    assert.deepEqual(contentsOf(response), ['Segunda do dono', 'Primeira do dono'])
    const [post] = (response.body() as ApiBody).data.posts
    assert.isFalse(post.isLiked)
    assert.equal(post.likesCount, 0)
    assert.equal(post.missionaryId, owner.missionary.id)
  })

  test('username desconhecido devolve lista vazia', async ({ client, assert }) => {
    const owner = await createActiveMissionary()
    await createPost(client, owner, 'Postagem')

    const response = await client.get(url.index()).qs({ username: 'ninguem_aqui' })

    response.assertStatus(200)
    assert.lengthOf((response.body() as ApiBody).data.posts, 0)
  })

  test('recusa username com formato inválido', async ({ client }) => {
    const response = await client.get(url.index()).qs({ username: 'a b' })

    response.assertStatus(422)
    response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
  })

  test('o visitante anônimo detalha a postagem visível, sem curtida', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const { id } = await createPost(client, owner, 'Postagem pública')

    const response = await client.get(url.show(id))

    response.assertStatus(200)
    const post = (response.body() as ApiBody).data.post
    assert.equal(post.content, 'Postagem pública')
    assert.isFalse(post.isLiked)
  })

  test('curtida: o apoiador logado vê isLiked e o anônimo vê o contador com o delta pendente', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const { id } = await createPost(client, owner, 'Postagem curtida')
    const supporter = await createActiveSupporter()
    const supporterToken = await loginAs(client, supporter.user, supporter.password)

    const like = await client.post(likeUrl.store(id)).bearerToken(supporterToken)
    like.assertStatus(200)

    const mine = await client.get(url.show(id)).bearerToken(supporterToken)
    const mineList = await client
      .get(url.index())
      .qs({ username: owner.user.username })
      .bearerToken(supporterToken)
    assert.isTrue((mine.body() as ApiBody).data.post.isLiked)
    assert.equal((mine.body() as ApiBody).data.post.likesCount, 1)
    assert.isTrue((mineList.body() as ApiBody).data.posts[0].isLiked)

    // O delta ainda está no buffer (sem flush): o anônimo também o vê somado.
    const stored = await Post.findOrFail(id)
    assert.equal(stored.likesCount, 0)
    const anonymous = await client.get(url.show(id))
    const anonymousList = await client.get(url.index()).qs({ username: owner.user.username })
    assert.isFalse((anonymous.body() as ApiBody).data.post.isLiked)
    assert.equal((anonymous.body() as ApiBody).data.post.likesCount, 1)
    assert.isFalse((anonymousList.body() as ApiBody).data.posts[0].isLiked)
    assert.equal((anonymousList.body() as ApiBody).data.posts[0].likesCount, 1)
  })

  test('não mostra a ninguém além do dono e do admin a postagem de perfil em análise', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const { token, id } = await createPost(client, owner, 'Perfil em análise')
    // Conta ativa, mas o perfil de missionário ainda aguarda aprovação.
    owner.missionary.status = MissionaryStatus.PENDING_APPROVAL
    await owner.missionary.save()
    const byOwner = { username: owner.user.username }

    const stranger = await createActiveSupporter()
    const strangerToken = await loginAs(client, stranger.user, stranger.password)
    const { user: admin, password: adminPassword } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const adminToken = await loginAs(client, admin, adminPassword)

    const anonymous = await client.get(url.index()).qs(byOwner)
    const anonymousDetail = await client.get(url.show(id))
    assert.lengthOf(contentsOf(anonymous), 0)
    anonymousDetail.assertStatus(404)
    anonymousDetail.assertBodyContains({ code: 'E_POST_NOT_FOUND' })

    const strangerList = await client.get(url.index()).qs(byOwner).bearerToken(strangerToken)
    const strangerDetail = await client.get(url.show(id)).bearerToken(strangerToken)
    assert.lengthOf(contentsOf(strangerList), 0)
    strangerDetail.assertStatus(404)

    const mine = await client.get(url.index()).qs(byOwner).bearerToken(token)
    const mineDetail = await client.get(url.show(id)).bearerToken(token)
    assert.deepEqual(contentsOf(mine), ['Perfil em análise'])
    mineDetail.assertStatus(200)

    const adminList = await client.get(url.index()).qs(byOwner).bearerToken(adminToken)
    const adminDetail = await client.get(url.show(id)).bearerToken(adminToken)
    assert.deepEqual(contentsOf(adminList), ['Perfil em análise'])
    adminDetail.assertStatus(200)
  })

  test('o dono com a conta ainda pendente vê as próprias postagens', async ({ client, assert }) => {
    const owner = await createMissionaryTestUser()
    const { token, id } = await createPost(client, owner, 'Antes da aprovação')
    // A conta volta a esperar aprovação, com a sessão ainda aberta
    await owner.user.merge({ membershipStatus: MembershipStatus.PENDING_APPROVAL }).save()

    const anonymous = await client.get(url.index()).qs({ missionaryId: owner.missionary.id })
    assert.lengthOf(contentsOf(anonymous), 0)
    const anonymousDetail = await client.get(url.show(id))
    anonymousDetail.assertStatus(404)

    const mine = await client
      .get(url.index())
      .qs({ missionaryId: owner.missionary.id })
      .bearerToken(token)
    assert.deepEqual(contentsOf(mine), ['Antes da aprovação'])
    const mineDetail = await client.get(url.show(id)).bearerToken(token)
    mineDetail.assertStatus(200)
  })

  test('esconde de todos a postagem de missionário desativado, menos do admin', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const { id } = await createPost(client, owner, 'De conta desativada')
    const { user: admin, password: adminPassword } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const adminToken = await loginAs(client, admin, adminPassword)
    owner.user.deletedAt = DateTime.now()
    await owner.user.save()

    const anonymous = await client.get(url.index()).qs({ missionaryId: owner.missionary.id })
    assert.lengthOf(contentsOf(anonymous), 0)
    const anonymousDetail = await client.get(url.show(id))
    anonymousDetail.assertStatus(404)

    // Exclusão lógica da conta vale até para o admin, como antes.
    const adminList = await client
      .get(url.index())
      .qs({ missionaryId: owner.missionary.id })
      .bearerToken(adminToken)
    assert.lengthOf(contentsOf(adminList), 0)
  })

  test('esconde a postagem de quem perdeu o papel de missionário', async ({ client, assert }) => {
    const owner = await createActiveMissionary()
    const { id } = await createPost(client, owner, 'Papel trocado')
    owner.user.role = UserRole.SUPPORTER
    await owner.user.save()

    const anonymous = await client.get(url.index()).qs({ username: owner.user.username })
    assert.lengthOf(contentsOf(anonymous), 0)
    const anonymousDetail = await client.get(url.show(id))
    anonymousDetail.assertStatus(404)
  })

  test('postagem removida some da leitura pública', async ({ client, assert }) => {
    const owner = await createActiveMissionary()
    const { token, id } = await createPost(client, owner, 'Removida')
    await createPost(client, owner, 'Mantida')

    const removed = await client.delete(url.destroy(id)).bearerToken(token)
    removed.assertStatus(200)

    const anonymous = await client.get(url.index()).qs({ username: owner.user.username })
    assert.deepEqual(contentsOf(anonymous), ['Mantida'])
    const detail = await client.get(url.show(id))
    detail.assertStatus(404)
    detail.assertBodyContains({ code: 'E_POST_NOT_FOUND' })
  })

  test('uma consulta com token inválido continua pública', async ({ client, assert }) => {
    const owner = await createActiveMissionary()
    await createPost(client, owner, 'Visível')

    const response = await client
      .get(url.index())
      .qs({ username: owner.user.username })
      .bearerToken('token-invalido')

    response.assertStatus(200)
    assert.deepEqual(contentsOf(response), ['Visível'])
  })
})

test.group('Posts - cache da leitura anônima (ADR-0045)', (group) => {
  group.each.setup(async () => {
    await clearCounterBuffers()
    await new PublicReadCache('posts').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await clearCounterBuffers()
    }
  })

  async function ownerWithPost(client: Parameters<typeof loginAs>[0], content: string) {
    const owner = await createActiveMissionary()
    const token = await loginAs(client, owner.user, owner.password)
    const response = await client.post(url.store()).bearerToken(token).json({ content })
    response.assertStatus(200)
    return { owner, token, id: (response.body() as ApiBody).data.post.id as string }
  }

  const contentsOf = (response: { body(): unknown }): string[] =>
    (response.body() as ApiBody).data.posts.map((post: any) => post.content)

  test('a leitura anônima vem do cache; a logada vai sempre ao banco', async ({
    client,
    assert,
  }) => {
    const { owner, token, id } = await ownerWithPost(client, 'Original')
    const byOwner = { username: owner.user.username }

    const first = await client.get(url.show(id))
    first.assertStatus(200)
    await client.get(url.index()).qs(byOwner)

    // Mudança fora dos fluxos do dono (sem invalidação): o anônimo vê a cópia em cache
    await Post.query().where('id', id).update({ content: 'Mudado no banco' })

    const cachedShow = await client.get(url.show(id))
    const cachedList = await client.get(url.index()).qs(byOwner)
    assert.equal((cachedShow.body() as ApiBody).data.post.content, 'Original')
    assert.deepEqual(contentsOf(cachedList), ['Original'])

    const logged = await client.get(url.show(id)).bearerToken(token)
    const loggedList = await client.get(url.index()).qs(byOwner).bearerToken(token)
    assert.equal((logged.body() as ApiBody).data.post.content, 'Mudado no banco')
    assert.deepEqual(contentsOf(loggedList), ['Mudado no banco'])
  })

  test('criar, editar e remover pelo dono invalidam o cache anônimo na hora', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const token = await loginAs(client, owner.user, owner.password)
    const byOwner = { username: owner.user.username }

    assert.deepEqual(contentsOf(await client.get(url.index()).qs(byOwner)), [])

    const created = await client.post(url.store()).bearerToken(token).json({ content: 'Nova' })
    const id = (created.body() as ApiBody).data.post.id as string
    assert.deepEqual(contentsOf(await client.get(url.index()).qs(byOwner)), ['Nova'])
    await client.get(url.show(id))

    await client.patch(url.update(id)).bearerToken(token).json({ content: 'Editada' })
    const shown = await client.get(url.show(id))
    assert.equal((shown.body() as ApiBody).data.post.content, 'Editada')
    assert.deepEqual(contentsOf(await client.get(url.index()).qs(byOwner)), ['Editada'])

    await client.delete(url.destroy(id)).bearerToken(token)
    const removed = await client.get(url.show(id))
    removed.assertStatus(404)
    assert.deepEqual(contentsOf(await client.get(url.index()).qs(byOwner)), [])
  })

  test('a escrita do admin também invalida o cache anônimo', async ({ client, assert }) => {
    const { id } = await ownerWithPost(client, 'Antes do admin')
    const { user: admin, password } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const adminToken = await loginAs(client, admin, password)

    await client.get(url.show(id))
    await client.patch(url.update(id)).bearerToken(adminToken).json({ content: 'Pelo admin' })

    const shown = await client.get(url.show(id))
    assert.equal((shown.body() as ApiBody).data.post.content, 'Pelo admin')
  })

  test('sem o Dragonfly a leitura anônima segue direto do banco', async ({ client, assert }) => {
    const { id } = await ownerWithPost(client, 'Sem cache')
    const originalGet = cache.get.bind(cache)
    cache.get = async () => {
      throw new Error('dragonfly down')
    }

    try {
      const response = await client.get(url.show(id))
      response.assertStatus(200)
      assert.equal((response.body() as ApiBody).data.post.content, 'Sem cache')
    } finally {
      cache.get = originalGet
    }
  })

  test('cabeçalhos: anônimo público e curto, logado privado, erro sem cache', async ({
    client,
    assert,
  }) => {
    const { owner, token, id } = await ownerWithPost(client, 'Cabeçalhos')

    for (const path of [url.show(id), `${url.index()}?username=${owner.user.username}`]) {
      const anonymous = await client.get(path)
      anonymous.assertStatus(200)
      assert.equal(
        anonymous.header('cache-control'),
        'public, max-age=30, stale-while-revalidate=60',
        path
      )
      assert.include(anonymous.header('vary') ?? '', 'Authorization', path)

      const logged = await client.get(path).bearerToken(token)
      assert.equal(logged.header('cache-control'), 'private, no-store', path)
    }

    const missing = await client.get(url.show('01900000-0000-7000-8000-000000000000'))
    missing.assertStatus(404)
    assert.equal(missing.header('cache-control'), 'no-store')
  })
})
