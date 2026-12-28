import { MembershipStatus } from '#enums/user/membership_status'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { UserRole } from '#enums/user/user_role'
import ImpactProject from '#models/impact_project'
import cache from '#services/shared/cache/cache'
import { createTestUser } from '#tests/functional/auth/helpers'
import {
  assertNoStorageInternals,
  createTestMediaAsset,
  loginAs,
  queuedDiscardIds,
} from '#tests/functional/media_asset/helpers'
import type { ApiBody } from '#tests/functional/media_asset/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { createMissionaryTestUser } from '#tests/functional/missionary/helpers'
import { PublicReadCache } from '#services/shared/cache/public_read_cache'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

const url = {
  index: () => router.builder().make('v1.impact_projects.index')!,
  store: () => router.builder().make('v1.impact_projects.store')!,
  show: (id: string) => router.builder().params({ id }).make('v1.impact_projects.show')!,
  update: (id: string) => router.builder().params({ id }).make('v1.impact_projects.update')!,
  destroy: (id: string) => router.builder().params({ id }).make('v1.impact_projects.destroy')!,
}

const YOUTUBE_EMBED = 'https://www.youtube.com/embed/dQw4w9WgXcQ'

async function coverOf(user: Parameters<typeof createTestMediaAsset>[0]) {
  return createTestMediaAsset(user, MediaAssetPurpose.IMPACT_PROJECT_COVER)
}

async function coverIdOf(user: Parameters<typeof createTestMediaAsset>[0]) {
  const cover = await coverOf(user)
  return cover.id
}

test.group('Impact projects - CRUD', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('impact_projects').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('cria, lista, detalha, atualiza e remove projeto de impacto', async ({ client, assert }) => {
    const { user, password, missionary } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const cover = await coverOf(user)

    const store = await client.post(url.store()).bearerToken(token).json({
      title: 'Escola na Comunidade',
      description: 'Construção de uma escola comunitária',
      coverImageAssetId: cover.id,
      videoUrl: 'https://youtu.be/dQw4w9WgXcQ',
    })

    store.assertStatus(200)
    const stored = (store.body() as ApiBody).data.impactProject
    assert.equal(stored.missionaryId, missionary.id)
    assert.equal(stored.coverImage.id, cover.id)
    assert.isString(stored.coverImage.url)
    assertNoStorageInternals(assert, stored.coverImage)
    // NOTE: o link colado vira o endereço de embed (RF 9.2)
    assert.equal(stored.videoUrl, YOUTUBE_EMBED)
    assert.notProperty(stored, 'videoAssetId')

    const index = await client.get(url.index()).qs({ search: 'escola' }).bearerToken(token)
    index.assertStatus(200)
    const indexBody = index.body() as ApiBody
    assert.lengthOf(indexBody.data.impactProjects, 1)
    assert.deepEqual(indexBody.meta, { nextCursor: null, hasMore: false })

    const show = await client.get(url.show(stored.id)).bearerToken(token)
    show.assertStatus(200)
    assert.equal((show.body() as ApiBody).data.impactProject.title, 'Escola na Comunidade')

    const newCover = await coverOf(user)
    const update = await client.patch(url.update(stored.id)).bearerToken(token).json({
      title: 'Escola Comunitária',
      coverImageAssetId: newCover.id,
      videoUrl: 'https://vimeo.com/76979871',
    })

    update.assertStatus(200)
    const updated = (update.body() as ApiBody).data.impactProject
    assert.equal(updated.title, 'Escola Comunitária')
    assert.equal(updated.coverImage.id, newCover.id)
    assert.equal(updated.videoUrl, 'https://player.vimeo.com/video/76979871')
    // NOTE: a capa trocada é descartada depois do commit
    assert.include(await queuedDiscardIds(), cover.id)

    const removeVideo = await client
      .patch(url.update(stored.id))
      .bearerToken(token)
      .json({ videoUrl: null })
    removeVideo.assertStatus(200)
    assert.isNull((removeVideo.body() as ApiBody).data.impactProject.videoUrl)

    const destroy = await client.delete(url.destroy(stored.id)).bearerToken(token)
    destroy.assertStatus(200)
    assert.isNull(await ImpactProject.find(stored.id))
    assert.include(await queuedDiscardIds(), newCover.id)
  })

  test('permite um único projeto por missionário', async ({ client }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)

    for (const expectedStatus of [200, 409]) {
      const response = await client
        .post(url.store())
        .bearerToken(token)
        .json({
          title: 'Projeto',
          description: 'Descrição',
          coverImageAssetId: await coverIdOf(user),
        })

      response.assertStatus(expectedStatus)
      if (expectedStatus === 409) {
        response.assertBodyContains({ code: 'E_IMPACT_PROJECT_ALREADY_EXISTS' })
      }
    }
  })

  test('valida os campos (RF 9.2): {label}')
    .with([
      { label: 'sem título', body: { description: 'D' } },
      { label: 'sem descrição', body: { title: 'T' } },
      { label: 'sem capa', body: { title: 'T', description: 'D' }, noCover: true },
      {
        label: 'vídeo de outro site',
        body: { title: 'T', description: 'D', videoUrl: 'https://tiktok.com/@a/video/1' },
      },
      {
        label: 'vídeo que não é link',
        body: { title: 'T', description: 'D', videoUrl: 'meu vídeo' },
      },
      { label: 'título longo demais', body: { title: 'x'.repeat(256), description: 'D' } },
    ])
    .run(async ({ client, assert }, row) => {
      const { user, password, missionary } = await createMissionaryTestUser()
      const token = await loginAs(client, user, password)
      const cover = await coverOf(user)
      const body = row.noCover ? row.body : { coverImageAssetId: cover.id, ...row.body }

      const response = await client.post(url.store()).bearerToken(token).json(body)

      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
      assert.isNull(await ImpactProject.findBy('missionaryId', missionary.id))
    })

  test('recusa capa que não pode ser anexada: {label}')
    .with([
      { label: 'de outro usuário', otherOwner: true },
      { label: 'upload pendente', status: MediaAssetStatus.PENDING_UPLOAD },
      { label: 'imagem de post', purpose: MediaAssetPurpose.POST_IMAGE },
    ])
    .run(async ({ client }, row) => {
      const { user, password } = await createMissionaryTestUser()
      const { user: other } = await createTestUser()
      const token = await loginAs(client, user, password)
      const cover = await createTestMediaAsset(
        row.otherOwner ? other : user,
        row.purpose ?? MediaAssetPurpose.IMPACT_PROJECT_COVER,
        row.status ?? MediaAssetStatus.READY
      )

      const response = await client
        .post(url.store())
        .bearerToken(token)
        .json({ title: 'T', description: 'D', coverImageAssetId: cover.id })

      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_MEDIA_ASSET_NOT_ATTACHABLE' })
    })

  test('recusa capa já usada por outro projeto', async ({ client }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const store = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'T', description: 'D', coverImageAssetId: await coverIdOf(user) })
    const projectId = (store.body() as ApiBody).data.impactProject.id as string
    const project = await ImpactProject.findOrFail(projectId)
    const used = project.coverImageAssetId

    const { user: admin, password: adminPassword } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const { missionary: other } = await createMissionaryTestUser()
    const adminToken = await loginAs(client, admin, adminPassword)

    const response = await client
      .post(url.store())
      .bearerToken(adminToken)
      .json({ title: 'T', description: 'D', coverImageAssetId: used, missionaryId: other.id })

    response.assertStatus(422)
  })
})

test.group('Impact projects - listagem por cursor (ADR-0033)', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('impact_projects').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('pagina do mais recente ao mais antigo e filtra por missionário', async ({
    client,
    assert,
  }) => {
    const tokens: string[] = []
    const missionaries: string[] = []
    for (const title of ['Projeto A', 'Projeto B', 'Projeto C']) {
      // Perfis públicos: quem não é o dono só vê projeto de missionário aprovado e ativo.
      const { user, password, missionary } = await createActiveMissionary()
      const token = await loginAs(client, user, password)
      await client
        .post(url.store())
        .bearerToken(token)
        .json({ title, description: 'D', coverImageAssetId: await coverIdOf(user) })
      tokens.push(token)
      missionaries.push(missionary.id)
    }

    const first = await client
      .get(url.index())
      .qs({ search: 'Projeto', limit: 2 })
      .bearerToken(tokens[0])
    const firstBody = first.body() as ApiBody
    assert.deepEqual(
      firstBody.data.impactProjects.map((project: any) => project.title),
      ['Projeto C', 'Projeto B']
    )
    assert.isTrue(firstBody.meta!.hasMore)

    const second = await client
      .get(url.index())
      .qs({ search: 'Projeto', limit: 2, cursor: firstBody.meta!.nextCursor })
      .bearerToken(tokens[0])
    assert.deepEqual(
      (second.body() as ApiBody).data.impactProjects.map((project: any) => project.title),
      ['Projeto A']
    )

    const filtered = await client
      .get(url.index())
      .qs({ missionaryId: missionaries[1] })
      .bearerToken(tokens[0])
    assert.deepEqual(
      (filtered.body() as ApiBody).data.impactProjects.map((project: any) => project.title),
      ['Projeto B']
    )
  })
})

test.group('Impact projects - permissões', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('impact_projects').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('outro missionário não edita nem remove o projeto', async ({ client, assert }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const store = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'Meu', description: 'D', coverImageAssetId: await coverIdOf(user) })
    const projectId = (store.body() as ApiBody).data.impactProject.id as string

    const { user: other, password: otherPassword } = await createMissionaryTestUser()
    const otherToken = await loginAs(client, other, otherPassword)

    const update = await client
      .patch(url.update(projectId))
      .bearerToken(otherToken)
      .json({ title: 'Invadido' })
    update.assertStatus(403)
    update.assertBodyContains({ code: 'E_IMPACT_PROJECT_FORBIDDEN' })

    const destroy = await client.delete(url.destroy(projectId)).bearerToken(otherToken)
    destroy.assertStatus(403)
    const unchanged = await ImpactProject.findOrFail(projectId)
    assert.equal(unchanged.title, 'Meu')
  })

  test('apoiador não cria projeto', async ({ client }) => {
    const { user, password } = await createTestUser()
    const token = await loginAs(client, user, password)

    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'T', description: 'D', coverImageAssetId: await coverIdOf(user) })

    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_MISSIONARY_PROFILE_FORBIDDEN' })
  })

  test('admin edita e remove o projeto de um missionário', async ({ client, assert }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const store = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'Projeto', description: 'D', coverImageAssetId: await coverIdOf(user) })
    const projectId = (store.body() as ApiBody).data.impactProject.id as string

    const { user: admin, password: adminPassword } = await createTestUser()
    admin.role = UserRole.ADMIN
    await admin.save()
    const adminToken = await loginAs(client, admin, adminPassword)

    const update = await client
      .patch(url.update(projectId))
      .bearerToken(adminToken)
      .json({ title: 'Revisado' })
    update.assertStatus(200)

    const destroy = await client.delete(url.destroy(projectId)).bearerToken(adminToken)
    destroy.assertStatus(200)
    assert.isNull(await ImpactProject.find(projectId))
  })

  test('responde 404 para projeto inexistente', async ({ client }) => {
    const { user, password } = await createMissionaryTestUser()
    const token = await loginAs(client, user, password)
    const missingId = '01900000-0000-7000-8000-000000000000'

    const show = await client.get(url.show(missingId)).bearerToken(token)
    const update = await client.patch(url.update(missingId)).bearerToken(token).json({ title: 'X' })
    const destroy = await client.delete(url.destroy(missingId)).bearerToken(token)

    for (const response of [show, update, destroy]) {
      response.assertStatus(404)
      response.assertBodyContains({ code: 'E_IMPACT_PROJECT_NOT_FOUND' })
    }
  })

  test('escrita exige login: criar, editar e remover respondem 401 sem token', async ({
    client,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const created = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'Projeto', description: 'D', coverImageAssetId: await coverIdOf(user) })
    const id = (created.body() as ApiBody).data.impactProject.id

    const created401 = await client.post(url.store()).json({ title: 'X', description: 'D' })
    const updated401 = await client.patch(url.update(id)).json({ title: 'X' })
    const removed401 = await client.delete(url.destroy(id))

    created401.assertStatus(401)
    updated401.assertStatus(401)
    removed401.assertStatus(401)
  })
})

test.group('Impact projects - leitura pública (RF 9.3)', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('impact_projects').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  async function createProject(
    client: Parameters<typeof loginAs>[0],
    owner: { user: Parameters<typeof coverIdOf>[0]; password: string },
    title: string
  ) {
    const token = await loginAs(client, owner.user, owner.password)
    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title, description: 'Descrição', coverImageAssetId: await coverIdOf(owner.user) })
    response.assertStatus(200)
    return { token, id: (response.body() as ApiBody).data.impactProject.id as string }
  }

  test('o visitante anônimo lista e detalha o projeto de um perfil público', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const { id } = await createProject(client, owner, 'Projeto Público')

    const list = await client.get(url.index()).qs({ missionaryId: owner.missionary.id })
    list.assertStatus(200)
    assert.deepEqual(
      (list.body() as ApiBody).data.impactProjects.map((project: any) => project.title),
      ['Projeto Público']
    )

    const detail = await client.get(url.show(id))
    detail.assertStatus(200)
    assert.equal((detail.body() as ApiBody).data.impactProject.title, 'Projeto Público')
    assertNoStorageInternals(assert, (detail.body() as ApiBody).data.impactProject.coverImage)
  })

  test('filtra pelo username do missionário, como na URL do perfil público', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const other = await createActiveMissionary()
    await createProject(client, owner, 'Projeto do Dono')
    await createProject(client, other, 'Projeto de Outro')

    const response = await client
      .get(url.index())
      .qs({ username: owner.user.username.toUpperCase() })

    response.assertStatus(200)
    assert.deepEqual(
      (response.body() as ApiBody).data.impactProjects.map((project: any) => project.title),
      ['Projeto do Dono']
    )
  })

  test('não mostra a ninguém além do dono o projeto de quem não tem perfil público', async ({
    client,
    assert,
  }) => {
    const owner = await createMissionaryTestUser()
    const { token, id } = await createProject(client, owner, 'Projeto Pendente')
    // Perfil aprovado, mas com a conta pendente (sem perfil público).
    await owner.user.merge({ membershipStatus: MembershipStatus.PENDING_APPROVAL }).save()
    const other = await createActiveMissionary()
    const otherToken = await loginAs(client, other.user, other.password)
    const byOwner = { missionaryId: owner.missionary.id }

    const anonymous = await client.get(url.index()).qs(byOwner)
    const anonymousDetail = await client.get(url.show(id))
    assert.lengthOf((anonymous.body() as ApiBody).data.impactProjects, 0)
    anonymousDetail.assertStatus(404)

    const stranger = await client.get(url.index()).qs(byOwner).bearerToken(otherToken)
    const strangerDetail = await client.get(url.show(id)).bearerToken(otherToken)
    assert.lengthOf((stranger.body() as ApiBody).data.impactProjects, 0)
    strangerDetail.assertStatus(404)

    const mine = await client.get(url.index()).qs(byOwner).bearerToken(token)
    const mineDetail = await client.get(url.show(id)).bearerToken(token)
    assert.lengthOf((mine.body() as ApiBody).data.impactProjects, 1)
    mineDetail.assertStatus(200)
  })

  test('só mostra o projeto de quem tem perfil público: aprovado, missionário e ativo', async ({
    client,
    assert,
  }) => {
    const pendingApproval = await createActiveMissionary()
    const { id: pendingId } = await createProject(client, pendingApproval, 'Perfil em análise')
    // Conta ativa, mas o perfil de missionário ainda aguarda aprovação.
    pendingApproval.missionary.status = MissionaryStatus.PENDING_APPROVAL
    await pendingApproval.missionary.save()

    const notMissionary = await createActiveMissionary()
    const { id: roleId } = await createProject(client, notMissionary, 'Papel trocado')
    // Registro de missionário aprovado, mas a conta não tem mais o papel MISSIONARY.
    notMissionary.user.role = UserRole.SUPPORTER
    await notMissionary.user.save()

    const other = await createActiveMissionary()
    const otherToken = await loginAs(client, other.user, other.password)
    for (const [owner, id] of [
      [pendingApproval, pendingId],
      [notMissionary, roleId],
    ] as const) {
      const anonymous = await client.get(url.index()).qs({ missionaryId: owner.missionary.id })
      const anonymousDetail = await client.get(url.show(id))
      const stranger = await client
        .get(url.index())
        .qs({ missionaryId: owner.missionary.id })
        .bearerToken(otherToken)
      assert.lengthOf((anonymous.body() as ApiBody).data.impactProjects, 0)
      anonymousDetail.assertStatus(404)
      assert.lengthOf((stranger.body() as ApiBody).data.impactProjects, 0)
    }

    // O dono do perfil em análise continua vendo o próprio projeto.
    const ownerToken = await loginAs(client, pendingApproval.user, pendingApproval.password)
    const mine = await client.get(url.show(pendingId)).bearerToken(ownerToken)
    mine.assertStatus(200)
  })

  test('o dono ainda pendente cria e edita o próprio projeto', async ({ client, assert }) => {
    const owner = await createMissionaryTestUser()
    const { token, id } = await createProject(client, owner, 'Primeira versão')

    const updated = await client.patch(url.update(id)).bearerToken(token).json({ title: 'Nova' })

    updated.assertStatus(200)
    assert.equal((updated.body() as ApiBody).data.impactProject.title, 'Nova')
  })

  test('uma consulta anônima com token inválido continua pública', async ({ client }) => {
    const owner = await createActiveMissionary()
    await createProject(client, owner, 'Projeto Visível')

    const response = await client
      .get(url.index())
      .qs({ missionaryId: owner.missionary.id })
      .bearerToken('token-invalido')

    response.assertStatus(200)
  })
})

test.group('Impact projects - cache da leitura anônima (ADR-0045)', (group) => {
  group.each.setup(async () => {
    await new PublicReadCache('impact_projects').invalidate()
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  async function ownerWithProject(client: Parameters<typeof loginAs>[0], title: string) {
    const owner = await createActiveMissionary()
    const token = await loginAs(client, owner.user, owner.password)
    const response = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title, description: 'Descrição', coverImageAssetId: await coverIdOf(owner.user) })
    response.assertStatus(200)
    return { owner, token, id: (response.body() as ApiBody).data.impactProject.id as string }
  }

  const titlesOf = (response: { body(): unknown }) =>
    (response.body() as ApiBody).data.impactProjects.map((project: any) => project.title)

  test('a leitura anônima vem do cache; a logada vai sempre ao banco', async ({
    client,
    assert,
  }) => {
    const { owner, token, id } = await ownerWithProject(client, 'Original')
    const byOwner = { missionaryId: owner.missionary.id }

    const first = await client.get(url.show(id))
    first.assertStatus(200)
    await client.get(url.index()).qs(byOwner)

    // Mudança fora dos fluxos do dono (sem invalidação): o anônimo vê a cópia em cache
    await ImpactProject.query().where('id', id).update({ title: 'Mudado no banco' })

    const cachedShow = await client.get(url.show(id))
    const cachedList = await client.get(url.index()).qs(byOwner)
    assert.equal((cachedShow.body() as ApiBody).data.impactProject.title, 'Original')
    assert.deepEqual(titlesOf(cachedList), ['Original'])

    const logged = await client.get(url.show(id)).bearerToken(token)
    assert.equal((logged.body() as ApiBody).data.impactProject.title, 'Mudado no banco')
  })

  test('criar, editar e remover pelo dono invalidam o cache anônimo na hora', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const token = await loginAs(client, owner.user, owner.password)
    const byOwner = { missionaryId: owner.missionary.id }

    const empty = await client.get(url.index()).qs(byOwner)
    assert.deepEqual(titlesOf(empty), [])

    const created = await client
      .post(url.store())
      .bearerToken(token)
      .json({ title: 'Novo', description: 'D', coverImageAssetId: await coverIdOf(owner.user) })
    const id = (created.body() as ApiBody).data.impactProject.id as string
    assert.deepEqual(titlesOf(await client.get(url.index()).qs(byOwner)), ['Novo'])
    await client.get(url.show(id))

    await client.patch(url.update(id)).bearerToken(token).json({ title: 'Editado' })
    const shown = await client.get(url.show(id))
    assert.equal((shown.body() as ApiBody).data.impactProject.title, 'Editado')
    assert.deepEqual(titlesOf(await client.get(url.index()).qs(byOwner)), ['Editado'])

    await client.delete(url.destroy(id)).bearerToken(token)
    const removed = await client.get(url.show(id))
    removed.assertStatus(404)
    assert.deepEqual(titlesOf(await client.get(url.index()).qs(byOwner)), [])
  })

  test('sem o Dragonfly a leitura anônima segue direto do banco', async ({ client, assert }) => {
    const { id } = await ownerWithProject(client, 'Sem cache')
    const originalGet = cache.get.bind(cache)
    cache.get = async () => {
      throw new Error('dragonfly down')
    }

    try {
      const response = await client.get(url.show(id))
      response.assertStatus(200)
      assert.equal((response.body() as ApiBody).data.impactProject.title, 'Sem cache')
    } finally {
      cache.get = originalGet
    }
  })
})
