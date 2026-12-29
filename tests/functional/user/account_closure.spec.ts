import { MISSIONARY_SEARCH_REMOVAL_JOB_NAME } from '#constants/missionary_search'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { flushCounters } from '#jobs/counter/flush_counters_job'
import FaithCommunity from '#models/faith_community'
import Follower from '#models/follower'
import ImpactProject from '#models/impact_project'
import Like from '#models/like'
import MediaAsset from '#models/media_asset'
import Post from '#models/post'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import { CloseAccountService } from '#services/user/close_account_service'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { findSecurityNotification } from '#tests/helpers/security_notification_helper'
import { randomPassword } from '#tests/functional/auth/helpers'
import { createActiveMissionary, createActiveSupporter } from '#tests/functional/follower/helpers'
import {
  createTestMediaAsset,
  loginAs,
  queuedDiscardIds,
} from '#tests/functional/media_asset/helpers'
import type { ApiBody } from '#tests/functional/media_asset/helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { expireAccess, refreshAs } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

type ErrorBody = {
  message: string
  code: string
  errors?: { field: string; rule: string; message: string }[]
}
type TokensBody = { data: IssuedSession }

const DEACTIVATED_MESSAGE = 'Conta desativada. Fale com o suporte para reativá-la.'

const closeAccountUrl = () => router.builder().make('v1.account.destroy')!

async function loginTokens(client: ApiClient, user: User, password: string) {
  const response = await client
    .post(router.builder().make('v1.auth.access_tokens.store')!)
    .json({ login: user.email, password })
  return (response.body() as TokensBody).data
}

function closeAccount(client: ApiClient, accessToken: string, currentPassword: string) {
  return client
    .delete(closeAccountUrl())
    .header('Authorization', `Bearer ${accessToken}`)
    .json({ currentPassword })
}

async function findSearchRemovalJob(userId: string) {
  const jobs = await searchIndexingQueue.getJobs(['waiting', 'active', 'completed'])
  return (
    jobs.find((job) => job.name === MISSIONARY_SEARCH_REMOVAL_JOB_NAME && job.data.id === userId) ??
    null
  )
}

async function createPostAndProject(user: User, missionaryId: string) {
  const post = await Post.create({
    missionaryId,
    content: 'Notícias do campo',
    slug: `post-${uuidv7()}`,
  })
  const cover = await createTestMediaAsset(user, MediaAssetPurpose.IMPACT_PROJECT_COVER)
  const project = await ImpactProject.create({
    missionaryId,
    title: `Projeto ${uuidv7()}`,
    description: 'Projeto de impacto',
    coverImageAssetId: cover.id,
  })
  return { post, project }
}

test.group('User - encerramento de conta (validações)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('rejeita requisição sem autenticação com 401', async ({ client }) => {
    const response = await client
      .delete(closeAccountUrl())
      .json({ currentPassword: randomPassword() })

    response.assertStatus(401)
  })

  test('exige a senha atual', async ({ client, assert }) => {
    const { user, password } = await createActiveSupporter()
    const accessToken = await loginAs(client, user, password)

    const response = await client
      .delete(closeAccountUrl())
      .header('Authorization', `Bearer ${accessToken}`)
      .json({})

    response.assertStatus(422)
    assert.equal((response.body() as ErrorBody).errors?.[0].field, 'currentPassword')
  })

  test('senha atual incorreta responde 422 no campo currentPassword e não encerra a conta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, randomPassword())

    response.assertStatus(422)
    const body = response.body() as ErrorBody
    assert.equal(body.code, 'E_VALIDATION_ERROR')
    assert.equal(body.errors?.[0].field, 'currentPassword')
    assert.equal(body.errors?.[0].rule, 'current_password')

    const persisted = await User.findOrFail(user.id)
    assert.isNull(persisted.deletedAt)
  })

  test('administrador não pode encerrar a própria conta (403)', async ({ client, assert }) => {
    const { user, password } = await createActiveSupporter()
    user.role = UserRole.ADMIN
    await user.save()
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, password)

    response.assertStatus(403)
    assert.equal((response.body() as ErrorBody).code, 'E_ACCOUNT_CLOSURE_FORBIDDEN')

    const persisted = await User.findOrFail(user.id)
    assert.isNull(persisted.deletedAt)
  })
})

test.group('User - encerramento de conta de missionário (desativação)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('desativa a conta, registra auditoria e tira o missionário da busca', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, password)

    response.assertStatus(200)
    assert.deepEqual(response.body(), { data: { closure: 'DEACTIVATED' } })

    const persisted = await User.findOrFail(user.id)
    assert.isNotNull(persisted.deletedAt)
    // NOTE: e-mail e username continuam reservados para uma futura reativação
    assert.equal(persisted.email, user.email)
    assert.equal(persisted.username, user.username)

    const audit = await UserActionAudit.query().where('targetId', user.id).firstOrFail()
    assert.equal(audit.actionType, SystemAction.ACCOUNT_INACTIVATED)
    assert.equal(audit.actorId, user.id)

    const job = await findSearchRemovalJob(user.id)
    assert.isNotNull(job)
    await job?.remove()
  })

  test('revoga as sessões: access token e refresh token antigos deixam de valer', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const other = await loginTokens(client, user, password)
    const current = await loginTokens(client, user, password)

    const response = await closeAccount(client, current.accessToken, password)
    response.assertStatus(200)

    const profile = await client
      .get(router.builder().make('v1.profile.show')!)
      .header('Authorization', `Bearer ${other.accessToken}`)
    profile.assertStatus(401)

    const refresh = await refreshAs(client, other)
    refresh.assertStatus(401)
    assert.equal((refresh.body() as ErrorBody).code, 'E_SESSION_ENDED')
  })

  test('conta desativada fora do fluxo (sem revogar sessões) também não acessa nada, nem renovando', async ({
    client,
  }) => {
    const { user, password } = await createActiveMissionary()
    const tokens = await loginTokens(client, user, password)
    // NOTE: simula um refresh concorrente com o encerramento — a conta já está
    // desativada, mas as sessões ainda não foram revogadas
    user.deletedAt = DateTime.now()
    await user.save()

    const profile = await client
      .get(router.builder().make('v1.profile.show')!)
      .header('Authorization', `Bearer ${tokens.accessToken}`)
    profile.assertStatus(401)

    await expireAccess(tokens)
    const refresh = await refreshAs(client, tokens)
    // A renovação não consulta o banco (ADR-0049); o acesso novo continua sem valer
    refresh.assertStatus(200)
    const renewed = await client
      .get(router.builder().make('v1.profile.show')!)
      .bearerToken((refresh.body() as TokensBody).data.accessToken)
    renewed.assertStatus(401)
  })

  test('recusa o login com a senha certa: 403 E_ACCOUNT_DEACTIVATED', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    login.assertStatus(403)
    assert.deepEqual(login.body(), { message: DEACTIVATED_MESSAGE, code: 'E_ACCOUNT_DEACTIVATED' })
  })

  test('senha errada numa conta desativada continua respondendo credenciais inválidas', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password: randomPassword() })

    login.assertStatus(400)
    assert.equal((login.body() as ErrorBody).code, 'E_INVALID_CREDENTIALS')
  })

  test('não envia e-mail de redefinição de senha para conta desativada', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const response = await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })
    response.assertStatus(200)

    const match = await findSecurityNotification(
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      (payload) => payload.email === user.email
    )
    assert.isNull(match)
  })

  test('some o perfil público e a área de doação (404)', async ({ client }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)

    const before = await client.get(
      router.builder().params({ username: user.username }).make('v1.public.missionaries.show')!
    )
    before.assertStatus(200)

    await closeAccount(client, accessToken, password)

    const profile = await client.get(
      router.builder().params({ username: user.username }).make('v1.public.missionaries.show')!
    )
    profile.assertStatus(404)

    const donation = await client.get(
      router.builder().params({ username: user.username }).make('v1.public.missionaries.donation')!
    )
    donation.assertStatus(404)
  })

  test('somem as postagens e o projeto de impacto, na listagem e no detalhe', async ({
    client,
    assert,
  }) => {
    const { user, password, missionary } = await createActiveMissionary()
    const { post, project } = await createPostAndProject(user, missionary.id)
    const viewer = await createActiveSupporter()
    const viewerToken = await loginAs(client, viewer.user, viewer.password)
    const accessToken = await loginAs(client, user, password)

    await closeAccount(client, accessToken, password)

    const posts = await client
      .get(router.builder().make('v1.posts.index')!)
      .qs({ missionaryId: missionary.id })
      .header('Authorization', `Bearer ${viewerToken}`)
    posts.assertStatus(200)
    assert.lengthOf((posts.body() as ApiBody).data.posts, 0)

    const postShow = await client
      .get(router.builder().params({ id: post.id }).make('v1.posts.show')!)
      .header('Authorization', `Bearer ${viewerToken}`)
    postShow.assertStatus(404)

    const projects = await client
      .get(router.builder().make('v1.impact_projects.index')!)
      .qs({ missionaryId: missionary.id })
      .header('Authorization', `Bearer ${viewerToken}`)
    projects.assertStatus(200)
    assert.lengthOf((projects.body() as ApiBody).data.impactProjects, 0)

    const projectShow = await client
      .get(router.builder().params({ id: project.id }).make('v1.impact_projects.show')!)
      .header('Authorization', `Bearer ${viewerToken}`)
    projectShow.assertStatus(404)
  })

  test('some do feed e das listas dos seguidores, mas o vínculo de seguidor é mantido', async ({
    client,
    assert,
  }) => {
    const { user, password, missionary } = await createActiveMissionary()
    await Post.create({ missionaryId: missionary.id, content: 'Oi', slug: `post-${uuidv7()}` })
    const follower = await createActiveSupporter()
    const followerToken = await loginAs(client, follower.user, follower.password)

    const follow = await client
      .post(router.builder().params({ id: user.id }).make('v1.user_follows.store')!)
      .header('Authorization', `Bearer ${followerToken}`)
    follow.assertStatus(200)

    const feedBefore = await client
      .get(router.builder().make('v1.feeds.index')!)
      .header('Authorization', `Bearer ${followerToken}`)
    assert.lengthOf((feedBefore.body() as ApiBody).data.posts, 1)

    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const feed = await client
      .get(router.builder().make('v1.feeds.index')!)
      .header('Authorization', `Bearer ${followerToken}`)
    feed.assertStatus(200)
    assert.lengthOf((feed.body() as ApiBody).data.posts, 0)

    const following = await client
      .get(router.builder().params({ id: follower.user.id }).make('v1.following.index')!)
      .header('Authorization', `Bearer ${followerToken}`)
    following.assertStatus(200)
    assert.lengthOf((following.body() as ApiBody).data.following, 0)

    const link = await Follower.query()
      .where('followerId', follower.user.id)
      .where('followingId', user.id)
      .first()
    assert.isNotNull(link)
  })

  test('o username continua indisponível para novos cadastros', async ({ client, assert }) => {
    const { user, password } = await createActiveMissionary()
    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const response = await client
      .get(router.builder().make('v1.username_availability.show')!)
      .qs({ username: user.username })

    response.assertStatus(200)
    assert.isFalse((response.body() as ApiBody).data.available)
  })
})

test.group('User - encerramento de conta de apoiador (exclusão)', (group) => {
  group.each.setup(async () => {
    await new CounterBufferService().clearAll()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return async () => {
      await rollback()
      await new CounterBufferService().clearAll()
    }
  })

  test('exclui a conta e mantém a auditoria sem vínculo', async ({ client, assert }) => {
    const { user, password } = await createActiveSupporter()
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, password)

    response.assertStatus(200)
    assert.deepEqual(response.body(), { data: { closure: 'DELETED' } })
    assert.isNull(await User.find(user.id))

    const audit = await UserActionAudit.query()
      .where('actionType', SystemAction.ACCOUNT_DELETED)
      .whereRaw(`metadata->>'closure' = ?`, ['DELETED'])
      .whereRaw(`metadata->>'role' = ?`, [UserRole.SUPPORTER])
      .orderBy('createdAt', 'desc')
      .firstOrFail()
    assert.isNull(audit.actorId)
    assert.isNull(audit.targetId)
  })

  test('remove vínculos de seguidor e curtidas e corrige os contadores via buffer', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveSupporter()
    const { user: missionaryUser, missionary } = await createActiveMissionary()
    const viewer = await createActiveSupporter()
    const post = await Post.create({
      missionaryId: missionary.id,
      content: 'Post para curtir antes de encerrar a conta',
      slug: `post-${uuidv7()}`,
    })
    const accessToken = await loginAs(client, user, password)
    const viewerToken = await loginAs(client, viewer.user, viewer.password)

    const follow = await client
      .post(router.builder().params({ id: missionaryUser.id }).make('v1.user_follows.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
    follow.assertStatus(200)

    const like = await client
      .post(router.builder().params({ id: post.id }).make('v1.post_likes.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
    like.assertStatus(200)

    // Não faz flush antes do delete para garantir que delta +1 e -1 se anulem no buffer
    const response = await closeAccount(client, accessToken, password)
    response.assertStatus(200)

    const publicProfile = await client.get(
      router
        .builder()
        .params({ username: missionaryUser.username })
        .make('v1.public.missionaries.show')!
    )
    publicProfile.assertStatus(200)
    assert.equal((publicProfile.body() as ApiBody).data.missionary.followersCount, 0)

    const postShow = await client
      .get(router.builder().params({ id: post.id }).make('v1.posts.show')!)
      .header('Authorization', `Bearer ${viewerToken}`)
    postShow.assertStatus(200)
    assert.equal((postShow.body() as ApiBody).data.post.likesCount, 0)

    await flushCounters()

    await missionaryUser.refresh()
    await post.refresh()
    assert.equal(missionaryUser.followersCount, 0)
    assert.equal(post.likesCount, 0)

    const links = await Follower.query().where('followingId', missionaryUser.id)
    const likes = await Like.query().where('postId', post.id)
    assert.lengthOf(links, 0)
    assert.lengthOf(likes, 0)
  })

  test('mantém os itens de catálogo cadastrados por ele, sem dono', async ({ client, assert }) => {
    const { user, password } = await createActiveSupporter()
    const community = await FaithCommunity.create({
      name: `Igreja Teste ${uuidv7()}`,
      userId: user.id,
    })
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, password)
    response.assertStatus(200)

    await community.refresh()
    assert.isNull(community.userId)
  })

  test('descarta a foto de perfil (registro e arquivo no storage)', async ({ client, assert }) => {
    const { user, password } = await createActiveSupporter()
    const picture = await createTestMediaAsset(user, MediaAssetPurpose.PROFILE_PICTURE)
    user.profilePictureId = picture.id
    await user.save()
    const accessToken = await loginAs(client, user, password)

    const response = await closeAccount(client, accessToken, password)
    response.assertStatus(200)

    assert.include(await queuedDiscardIds(), picture.id)
    // NOTE: o registro só some quando o worker apaga o arquivo; até lá fica sem dono
    const asset = await MediaAsset.findOrFail(picture.id)
    assert.isNull(asset.uploadedByUserId)
  })

  test('o login depois da exclusão responde credenciais inválidas', async ({ client }) => {
    const { user, password } = await createActiveSupporter()
    const accessToken = await loginAs(client, user, password)
    await closeAccount(client, accessToken, password)

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    login.assertStatus(400)
  })
})

test.group('User - encerramento de conta (concorrência)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('decide pelo papel da linha bloqueada, não pelo snapshot da autenticação', async ({
    assert,
  }) => {
    const { user: snapshot, password } = await createActiveSupporter()
    // O snapshot é o que a autenticação carregou do banco (papel SUPPORTER)...
    await snapshot.refresh()
    // ...e uma conversão concorrente para missionário terminou depois da autenticação.
    await User.query().where('id', snapshot.id).update({ role: UserRole.MISSIONARY })

    const closure = await new CloseAccountService().execute(
      snapshot,
      { currentPassword: password },
      { ipAddress: null }
    )

    assert.equal(closure, 'DEACTIVATED')
    const persisted = await User.findOrFail(snapshot.id)
    assert.isNotNull(persisted.deletedAt)
  })
})
