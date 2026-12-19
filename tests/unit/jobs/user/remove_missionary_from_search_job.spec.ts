import { removeMissionaryFromSearch } from '#jobs/user/remove_missionary_from_search_job'
import { MissionarySearchService } from '#services/search/missionary_search_service'
import { v7 as uuidv7 } from 'uuid'
import { test } from '@japa/runner'

test.group('removeMissionaryFromSearch (job)', (group) => {
  // NOTE: indexar e remover esperam o refresh do Elasticsearch (`wait_for`)
  group.each.timeout(10_000)

  test('tira o missionário do índice de busca', async ({ assert }) => {
    const service = new MissionarySearchService()
    const userId = uuidv7()
    // NOTE: palavras reais e distintas — fragmentos hex colidem por fuzzy match
    const fullName = 'Quixotesco Rabugento Pirilampo'

    await service.index(userId, { fullName, email: `${userId}@example.com` })
    await removeMissionaryFromSearch({ id: userId })

    const results = await service.searchByName(fullName)
    assert.isFalse(results.some((doc) => doc.email === `${userId}@example.com`))
  })

  test('não falha quando o missionário já não está no índice', async () => {
    await removeMissionaryFromSearch({ id: uuidv7() })
  })
})
