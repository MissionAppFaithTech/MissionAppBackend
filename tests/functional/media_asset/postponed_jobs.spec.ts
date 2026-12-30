import { DELETE_MEDIA_ASSETS_JOB_NAME, PROCESS_MEDIA_ASSET_JOB_NAME } from '#constants/media_asset'
import {
  MISSIONARY_INDEXING_JOB_NAME,
  MISSIONARY_SEARCH_REMOVAL_JOB_NAME,
} from '#constants/missionary_search'
import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import { AccountClosure } from '#enums/user/account_closure'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { UserRole } from '#enums/user/user_role'
import MediaAssetUploaded from '#events/media_asset/media_asset_uploaded'
import MediaAssetsDiscarded from '#events/media_asset/media_assets_discarded'
import MissionaryApproved from '#events/missionary/missionary_approved'
import AccountClosed from '#events/user/account_closed'
import DeleteDiscardedMediaAssetsListener from '#listeners/media_asset/delete_discarded_media_assets_listener'
import ProcessMediaAssetListener from '#listeners/media_asset/process_media_asset_listener'
import IndexMissionaryListener from '#listeners/missionary/index_missionary_listener'
import RemoveMissionaryFromSearchListener from '#listeners/user/remove_missionary_from_search_listener'
import type User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { mediaProcessingQueue } from '#queues/media_processing_queue'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { PostponedJobsService } from '#services/shared/postponed_jobs_service'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { createTestMediaAsset } from '#tests/functional/media_asset/helpers'
import { pretendMemory } from '#tests/helpers/dragonfly_memory_helper'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

const queues = [mediaProcessingQueue, searchIndexingQueue]

/** Quantos jobs `name` à espera falam deste id. */
async function waiting(name: string, id: string): Promise<number> {
  let count = 0
  for (const queue of queues) {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized'])
    count += jobs.filter((job) => job.name === name && JSON.stringify(job.data).includes(id)).length
  }
  return count
}

const approve = (user: User, createdAt = DateTime.now()) =>
  UserActionAudit.create({
    actionType: SystemAction.MEMBERSHIP_APPROVED,
    actorId: user.id,
    targetId: user.id,
    createdAt,
  })

test.group('Jobs adiados com a memória do Dragonfly em 80% (ADR-0050)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('fotos e buscas novas esperam no banco e voltam à fila quando a memória baixa', async ({
    assert,
    cleanup,
  }) => {
    const { user } = await createActiveMissionary()
    const photo = await createTestMediaAsset(
      user,
      MediaAssetPurpose.POST_IMAGE,
      MediaAssetStatus.PROCESSING
    )
    await approve(user)
    const restore = pretendMemory('postpone')
    cleanup(restore)

    await new ProcessMediaAssetListener().handle(new MediaAssetUploaded(photo.id))
    await new IndexMissionaryListener().handle(new MissionaryApproved(user.id, user.fullName))
    assert.equal(await waiting(PROCESS_MEDIA_ASSET_JOB_NAME, photo.id), 0)
    assert.equal(await waiting(MISSIONARY_INDEXING_JOB_NAME, user.id), 0)

    restore()
    // Duas réplicas percebem a volta ao mesmo tempo: cada trabalho entra uma vez só
    await new PostponedJobsService().resume()
    await new PostponedJobsService().resume()

    assert.equal(await waiting(PROCESS_MEDIA_ASSET_JOB_NAME, photo.id), 1)
    assert.equal(await waiting(MISSIONARY_INDEXING_JOB_NAME, user.id), 1)
  })

  test('sair da busca e apagar arquivos nunca espera', async ({ assert, cleanup }) => {
    const { user } = await createActiveMissionary()
    const photo = await createTestMediaAsset(user)
    cleanup(pretendMemory('paused'))

    await new RemoveMissionaryFromSearchListener().handle(
      new AccountClosed(user.id, UserRole.MISSIONARY, AccountClosure.DEACTIVATED)
    )
    await new DeleteDiscardedMediaAssetsListener().handle(new MediaAssetsDiscarded([photo.id]))

    assert.equal(await waiting(MISSIONARY_SEARCH_REMOVAL_JOB_NAME, user.id), 1)
    assert.equal(await waiting(DELETE_MEDIA_ASSETS_JOB_NAME, photo.id), 1)
  })

  test('só retoma o que falta: nem fotos prontas, nem aprovações antigas', async ({ assert }) => {
    const { user } = await createActiveMissionary()
    const ready = await createTestMediaAsset(user)
    await approve(user, DateTime.now().minus({ days: 8 }))

    await new PostponedJobsService().resume()

    assert.equal(await waiting(PROCESS_MEDIA_ASSET_JOB_NAME, ready.id), 0)
    assert.equal(await waiting(MISSIONARY_INDEXING_JOB_NAME, user.id), 0)
  })

  test('para de retomar se a memória sobe de novo no meio', async ({ assert, cleanup }) => {
    const { user } = await createActiveMissionary()
    const photo = await createTestMediaAsset(
      user,
      MediaAssetPurpose.POST_IMAGE,
      MediaAssetStatus.PROCESSING
    )
    cleanup(pretendMemory('postpone'))

    await new PostponedJobsService().resume()

    assert.equal(await waiting(PROCESS_MEDIA_ASSET_JOB_NAME, photo.id), 0)
  })

  test('retoma ao subir e a cada volta da memória, e insiste se falhar', async ({
    assert,
    cleanup,
  }) => {
    const service = new PostponedJobsService()
    const results: string[] = []
    let fails = false
    service.resume = async () => {
      results.push(fails ? 'falhou' : 'retomou')
      if (fails) throw new Error('banco fora do ar')
    }
    const check = async (times: number) => {
      for (let time = 0; time < times; time++) await service.follow()
      return results.splice(0)
    }

    assert.deepEqual(await check(3), ['retomou'], 'o processo anterior pode ter deixado algo')

    const restore = pretendMemory('postpone')
    cleanup(restore)
    assert.deepEqual(await check(2), [])
    restore()
    fails = true
    assert.deepEqual(await check(2), ['falhou', 'falhou'])
    fails = false
    assert.deepEqual(await check(2), ['retomou'])
  })
})
