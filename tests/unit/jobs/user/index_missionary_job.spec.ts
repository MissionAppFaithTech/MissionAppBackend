import { indexMissionary } from '#jobs/user/index_missionary_job'
import { MissionarySearchService } from '#services/search/missionary_search_service'
import { UserRole } from '#enums/user/user_role'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'

const search = () => new MissionarySearchService()

async function isIndexed(fullName: string) {
  const results = await search().searchByName(fullName)
  return results.some((doc) => doc.fullName === fullName)
}

test.group('indexMissionary (job)', () => {
  test('indexa o missionário no Elasticsearch a partir do payload', async ({ assert }) => {
    const { user } = await createActiveMissionary()
    const fullName = `Missionário Job ${user.id}`

    await indexMissionary({ id: user.id, fullName, email: user.email, role: UserRole.MISSIONARY })

    assert.isTrue(await isIndexed(fullName))
    await search().remove(user.id)
  }).timeout(30_000)

  test('não indexa uma conta que já foi desativada ou excluída', async ({ assert }) => {
    const { user } = await createActiveMissionary()
    user.deletedAt = DateTime.now()
    await user.save()
    const fullName = `Missionário Desativado ${user.id}`

    await indexMissionary({ id: user.id, fullName, email: user.email, role: UserRole.MISSIONARY })
    await indexMissionary({
      id: '019a0000-0000-7000-8000-00000000dead',
      fullName: `${fullName} excluído`,
      email: 'excluido@example.com',
      role: UserRole.MISSIONARY,
    })

    assert.isFalse(await isIndexed(fullName))
    assert.isFalse(await isIndexed(`${fullName} excluído`))
  }).timeout(30_000)

  test('retira o documento quando a conta é desativada enquanto ele é indexado', async ({
    assert,
    cleanup,
  }) => {
    const { user } = await createActiveMissionary()
    const fullName = `Missionário Corrida ${user.id}`
    const original = MissionarySearchService.prototype.index
    // Simula a remoção concorrente: a conta é desativada durante a gravação no índice.
    MissionarySearchService.prototype.index = async function (id, doc) {
      await original.call(this, id, doc)
      user.deletedAt = DateTime.now()
      await user.save()
    }
    cleanup(() => {
      MissionarySearchService.prototype.index = original
    })

    await indexMissionary({ id: user.id, fullName, email: user.email, role: UserRole.MISSIONARY })

    assert.isFalse(await isIndexed(fullName))
  }).timeout(30_000)
})
