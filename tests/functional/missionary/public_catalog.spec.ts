import { createTestUser } from '#tests/functional/auth/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import type { CatalogSearchKind } from '#constants/catalog_search'
import { CatalogSearchService } from '#services/search/catalog_search_service'
import FaithCommunity from '#models/faith_community'
import MissionaryAgency from '#models/missionary_agency'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { expectStatus, withPaceLimit } from '#tests/functional/rate_limit/helpers'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'

type ApiBody = { data: Record<string, any> }

type CatalogEntryAttributes = { name: string; phoneNumber: string; userId: string }

type Catalog = {
  label: string
  kind: CatalogSearchKind
  policy: 'catalog_missionary_agencies' | 'catalog_faith_communities'
  routes: 'v1.missionary_agencies' | 'v1.faith_communities'
  listKey: string
  itemKey: string
  create: (attributes: CatalogEntryAttributes) => Promise<MissionaryAgency | FaithCommunity>
}

const catalogs: Catalog[] = [
  {
    label: 'agências missionárias',
    kind: 'missionary_agencies',
    policy: 'catalog_missionary_agencies',
    routes: 'v1.missionary_agencies',
    listKey: 'missionaryAgencies',
    itemKey: 'missionaryAgency',
    create: (attributes) => MissionaryAgency.create(attributes),
  },
  {
    label: 'comunidades de fé',
    kind: 'faith_communities',
    policy: 'catalog_faith_communities',
    routes: 'v1.faith_communities',
    listKey: 'faithCommunities',
    itemKey: 'faithCommunity',
    create: (attributes) => FaithCommunity.create(attributes),
  },
]

/** Cria o item direto no banco e no índice de busca dos testes (ADR-0042). */
async function createCatalogEntry(catalog: Catalog, name: string) {
  const { user } = await createTestUser()
  const entry = await catalog.create({ name, phoneNumber: '+5511912345678', userId: user.id })
  await new CatalogSearchService(catalog.kind).upsert(entry)
  return entry
}

test.group('Catálogo público - agências missionárias e comunidades de fé', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('lista {label} sem autenticação aplicando o filtro search')
    .with(catalogs)
    .run(async ({ client, assert }, catalog) => {
      const marker = uuidv7().replaceAll('-', '').slice(-12)
      await createCatalogEntry(catalog, `Alvo ${marker}`)
      await createCatalogEntry(catalog, `Outro ${uuidv7()}`)

      const response = await client
        .get(router.builder().make(`${catalog.routes}.index`)!)
        .qs({ search: marker })
        .header('X-Forwarded-For', uniqueClientIp())

      response.assertStatus(200)
      const items = (response.body() as ApiBody).data[catalog.listKey] as Record<string, unknown>[]
      assert.deepEqual(
        items.map((item) => item.name),
        [`Alvo ${marker}`]
      )
      assert.notProperty(items[0], 'userId')
    })

  test('detalha {label} sem autenticação e sem expor o criador')
    .with(catalogs)
    .run(async ({ client, assert }, catalog) => {
      const entry = await createCatalogEntry(catalog, `Detalhe ${uuidv7()}`)

      const response = await client
        .get(router.builder().params({ id: entry.id }).make(`${catalog.routes}.show`)!)
        .header('X-Forwarded-For', uniqueClientIp())

      response.assertStatus(200)
      const item = (response.body() as ApiBody).data[catalog.itemKey] as Record<string, unknown>
      assert.equal(item.id, entry.id)
      assert.notProperty(item, 'userId')
    })

  test('mantém criação, atualização e remoção de {label} protegidas por auth')
    .with(catalogs)
    .run(async ({ client, assert }, catalog) => {
      const entry = await createCatalogEntry(catalog, `Protegida ${uuidv7()}`)

      const store = await client
        .post(router.builder().make(`${catalog.routes}.store`)!)
        .json({ name: 'Sem auth' })
      const update = await client
        .patch(router.builder().params({ id: entry.id }).make(`${catalog.routes}.update`)!)
        .json({ name: 'Sem auth' })
      const destroy = await client.delete(
        router.builder().params({ id: entry.id }).make(`${catalog.routes}.destroy`)!
      )

      store.assertStatus(401)
      update.assertStatus(401)
      destroy.assertStatus(401)

      await entry.refresh()
      assert.notEqual(entry.name, 'Sem auth')
    })

  test('limita a listagem de {label} por IP e devolve 429 com Retry-After')
    .with(catalogs)
    .run(async ({ client, assert }, catalog) => {
      const url = router.builder().make(`${catalog.routes}.index`)!
      const clientIp = uniqueClientIp()
      const list = (ip: string) => client.get(url).header('X-Forwarded-For', ip)

      await withPaceLimit(catalog.policy, 1, async () => {
        await expectStatus(list(clientIp), 200)

        const limited = await list(clientIp)
        limited.assertStatus(429)
        assert.isAbove(Number(limited.header('retry-after')), 0)

        await expectStatus(list(uniqueClientIp()), 200)
      })
    })

  test('conta o limite de cada catálogo separadamente', async ({ client }) => {
    const clientIp = uniqueClientIp()
    const list = (catalog: Catalog) =>
      client
        .get(router.builder().make(`${catalog.routes}.index`)!)
        .header('X-Forwarded-For', clientIp)
    const [agencies, communities] = catalogs

    await withPaceLimit(agencies.policy, 1, () =>
      withPaceLimit(communities.policy, 1, async () => {
        await expectStatus(list(agencies), 200)
        await expectStatus(list(agencies), 429)
        await expectStatus(list(communities), 200)
      })
    )
  })
})
