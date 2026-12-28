import { MissionarySearchService } from '#services/search/missionary_search_service'
import searchClient from '#services/shared/search/search_client'
import env from '#start/env'
import { v7 as uuidv7 } from 'uuid'
import { test } from '@japa/runner'

test.group('MissionarySearchService', (group) => {
  // NOTE: indexação usa `refresh: 'wait_for'` no Elasticsearch, que pode exceder 2s sob carga
  group.each.timeout(10_000)

  test('index() + searchByName() round-trip contra o Elasticsearch real sem expor email privado', async ({
    assert,
  }) => {
    const service = new MissionarySearchService()
    const userId = uuidv7()
    const fullName = `Missionário Teste ${userId}`

    await service.index(userId, { fullName })

    const results = await service.searchByName(fullName)
    const found = results.find((doc) => doc.fullName === fullName)

    assert.isDefined(found)
    assert.notProperty(found as Record<string, unknown>, 'email')
  })

  test('searchByName() não retorna documento de outro nome', async ({ assert }) => {
    const service = new MissionarySearchService()
    const userId = uuidv7()
    // NOTE: nome sem fragmento de UUID de propósito — hex aleatório é curto
    // o bastante pra colidir por fuzzy match (`AUTO`) com outros fragmentos
    // hex acumulados no índice de rodadas de teste anteriores (índice não é
    // limpo entre execuções). Palavras reais e distintas evitam o falso positivo.
    const fullName = 'Zzyzx Corcunda Estripulia'

    await service.index(userId, { fullName })

    const results = await service.searchByName('Frajola Bacamarte Xeretismo')

    assert.isFalse(results.some((doc) => doc.fullName === fullName))
  })

  test('grava no índice do próprio ambiente, nunca no de desenvolvimento', async ({ assert }) => {
    const prefix = env.get('ELASTIC_INDEX_PREFIX')
    // NOTE: .env.test define o prefixo; sem ele, a suíte escreveria no índice de desenvolvimento
    assert.isNotEmpty(prefix)

    const userId = uuidv7()
    await new MissionarySearchService().index(userId, { fullName: 'Ambiente Isolado' })

    const ids = await searchClient.searchIds(`${prefix}missionaries`, {
      query: { ids: { values: [userId] } },
    })
    assert.deepEqual(ids, [userId])
  })
})
