import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { indexMissionary } from '#jobs/user/index_missionary_job'
import { MissionarySearchService } from '#services/search/missionary_search_service'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'

const search = () => new MissionarySearchService()

async function isIndexed(fullName: string) {
  const results = await search().searchByName(fullName)
  return results.some((doc) => doc.fullName === fullName)
}

test.group('indexMissionary (job)', () => {
  test('indexa o missionário no Elasticsearch apenas com fullName público (sem email)', async ({
    assert,
  }) => {
    const { user } = await createActiveMissionary()
    const fullName = `Missionário Job ${user.id}`

    await indexMissionary({ id: user.id, fullName })

    const results = await search().searchByName(fullName)
    const doc = results.find((item) => item.fullName === fullName)
    assert.isDefined(doc)
    assert.notProperty(doc as Record<string, unknown>, 'email')
    await search().remove(user.id)
  }).timeout(30_000)

  test('não indexa uma conta que já foi desativada ou excluída', async ({ assert }) => {
    const { user } = await createActiveMissionary()
    user.deletedAt = DateTime.now()
    await user.save()
    const fullName = `Missionário Desativado ${user.id}`

    await indexMissionary({ id: user.id, fullName })
    await indexMissionary({
      id: '019a0000-0000-7000-8000-00000000dead',
      fullName: `${fullName} excluído`,
    })

    assert.isFalse(await isIndexed(fullName))
    assert.isFalse(await isIndexed(`${fullName} excluído`))
  }).timeout(30_000)

  test('não indexa quem ainda espera aprovação', async ({ assert }) => {
    const { user, missionary } = await createActiveMissionary()
    await missionary.merge({ status: MissionaryStatus.PENDING_APPROVAL }).save()
    const fullName = `Missionário Pendente ${user.id}`

    await indexMissionary({ id: user.id, fullName })

    assert.isFalse(await isIndexed(fullName))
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

    await indexMissionary({ id: user.id, fullName })

    assert.isFalse(await isIndexed(fullName))
  }).timeout(30_000)
})
