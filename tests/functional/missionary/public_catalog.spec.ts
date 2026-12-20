import { createTestUser } from '#tests/functional/auth/helpers'
import env from '#start/env'
import { BFF_SECRET_HEADER, CLIENT_IP_HEADER } from '#utils/client_ip'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import type { CatalogSearchKind } from '#constants/catalog_search'
import { CatalogSearchService } from '#services/search/catalog_search_service'
import FaithCommunity from '#models/faith_community'
import MissionaryAgency from '#models/missionary_agency'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { withRateLimitAt } from '#tests/functional/rate_limit/helpers'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'
import { v7 as uuidv7 } from 'uuid'

type ApiBody = { data: Record<string, any> }

type CatalogEntryAttributes = { name: string; phoneNumber: string; userId: string }

type Catalog = {
  label: string
  kind: CatalogSearchKind
  routes: 'v1.missionary_agencies' | 'v1.faith_communities'
  listKey: string
  itemKey: string
  create: (attributes: CatalogEntryAttributes) => Promise<MissionaryAgency | FaithCommunity>
}

const catalogs: Catalog[] = [
  {
    label: 'agências missionárias',
    kind: 'missionary_agencies',
    routes: 'v1.missionary_agencies',
    listKey: 'missionaryAgencies',
    itemKey: 'missionaryAgency',
    create: (attributes) => MissionaryAgency.create(attributes),
  },
  {
    label: 'comunidades de fé',
    kind: 'faith_communities',
    routes: 'v1.faith_communities',
    listKey: 'faithCommunities',
    itemKey: 'faithCommunity',
    create: (attributes) => FaithCommunity.create(attributes),
  },
]

const RATE_LIMIT_MAX_REQUESTS = 1500
const BFF_SERVER_LIMIT = 1500
const ipBucket = (kind: string, ip: string) => `rate_limit:public_catalog:${kind}:ip:${ip}`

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

  test('limita a listagem de {label} a 1500 por minuto por IP e devolve 429 com Retry-After')
    .with(catalogs)
    .run(async ({ client, assert }, catalog) => {
      const url = router.builder().make(`${catalog.routes}.index`)!
      const clientIp = uniqueClientIp()

      await withRateLimitAt(
        ipBucket(catalog.kind, clientIp),
        RATE_LIMIT_MAX_REQUESTS - 1,
        async () => {
          const lastAllowed = await client.get(url).header('X-Forwarded-For', clientIp)
          lastAllowed.assertStatus(200)

          const limited = await client.get(url).header('X-Forwarded-For', clientIp)
          limited.assertStatus(429)
          assert.equal(limited.header('retry-after'), '60')

          const otherIp = await client.get(url).header('X-Forwarded-For', uniqueClientIp())
          otherIp.assertStatus(200)
        }
      )
    })

  test('separa o limite por usuário atrás do BFF autenticado (ADR-0032)', async ({ client }) => {
    const url = router.builder().make('v1.faith_communities.index')!
    const bffIp = uniqueClientIp()
    // NOTE: segredos de teste gerados por execução (CSPRNG) — nada fixo no código
    const secret = randomBytes(32).toString('hex')
    const forgedSecret = randomBytes(32).toString('hex')
    const previous = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)

    try {
      const asUser = (userIp: string, headerSecret = secret) =>
        client
          .get(url)
          .header('X-Forwarded-For', bffIp)
          .header(BFF_SECRET_HEADER, headerSecret)
          .header(CLIENT_IP_HEADER, userIp)

      const firstUser = uniqueClientIp()
      await withRateLimitAt(
        ipBucket('faith_communities', firstUser),
        RATE_LIMIT_MAX_REQUESTS,
        async () => {
          const limited = await asUser(firstUser)
          limited.assertStatus(429)

          // NOTE: outro usuário atrás do mesmo BFF continua com orçamento próprio
          const other = await asUser(uniqueClientIp())
          other.assertStatus(200)
        }
      )

      // NOTE: sem o segredo certo o IP repassado é ignorado — conta pelo IP da conexão
      await withRateLimitAt(
        ipBucket('faith_communities', bffIp),
        RATE_LIMIT_MAX_REQUESTS,
        async () => {
          const forged = await asUser(uniqueClientIp(), forgedSecret)
          forged.assertStatus(429)
        }
      )
    } finally {
      env.set('BFF_SHARED_SECRET', previous ?? '')
    }
  })

  test('conta o limite de cada catálogo separadamente', async ({ client }) => {
    const clientIp = uniqueClientIp()

    await withRateLimitAt(
      ipBucket('missionary_agencies', clientIp),
      RATE_LIMIT_MAX_REQUESTS,
      async () => {
        const agencies = await client
          .get(router.builder().make('v1.missionary_agencies.index')!)
          .header('X-Forwarded-For', clientIp)
        agencies.assertStatus(429)

        const communities = await client
          .get(router.builder().make('v1.faith_communities.index')!)
          .header('X-Forwarded-For', clientIp)
        communities.assertStatus(200)
      }
    )
  })

  test('a busca cacheada no servidor do BFF usa cota própria, fora do limite por IP (ADR-0041)', async ({
    client,
  }) => {
    const url = router.builder().make('v1.missionary_agencies.index')!
    const connectionIp = uniqueClientIp()
    const secret = randomBytes(32).toString('hex')
    const previous = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)

    try {
      await withRateLimitAt(
        ipBucket('missionary_agencies', connectionIp),
        RATE_LIMIT_MAX_REQUESTS,
        async () => {
          const exhausted = await client.get(url).header('X-Forwarded-For', connectionIp)
          exhausted.assertStatus(429)

          // NOTE: mesmo IP de conexão, mas autenticado como BFF e sem IP de usuário
          // (busca cacheada com `use cache`) — não conta no limite por IP
          const fromBffServer = await client
            .get(url)
            .header('X-Forwarded-For', connectionIp)
            .header(BFF_SECRET_HEADER, secret)
          fromBffServer.assertStatus(200)

          // NOTE: com segredo falso, volta a contar pelo IP da conexão (já esgotado)
          const forged = await client
            .get(url)
            .header('X-Forwarded-For', connectionIp)
            .header(BFF_SECRET_HEADER, randomBytes(32).toString('hex'))
          forged.assertStatus(429)
        }
      )
    } finally {
      env.set('BFF_SHARED_SECRET', previous ?? '')
    }
  })

  test('a cota do servidor do BFF para em 1500 por minuto em cada catálogo', async ({ client }) => {
    const bucket = 'rate_limit:public_catalog:faith_communities:bff_server'
    const secret = randomBytes(32).toString('hex')
    const previous = env.get('BFF_SHARED_SECRET')
    env.set('BFF_SHARED_SECRET', secret)

    try {
      await withRateLimitAt(bucket, BFF_SERVER_LIMIT, async () => {
        const limited = await client
          .get(router.builder().make('v1.faith_communities.index')!)
          .header('X-Forwarded-For', uniqueClientIp())
          .header(BFF_SECRET_HEADER, secret)
        limited.assertStatus(429)

        const otherCatalog = await client
          .get(router.builder().make('v1.missionary_agencies.index')!)
          .header('X-Forwarded-For', uniqueClientIp())
          .header(BFF_SECRET_HEADER, secret)
        otherCatalog.assertStatus(200)
      })
    } finally {
      env.set('BFF_SHARED_SECRET', previous ?? '')
    }
  })
})
