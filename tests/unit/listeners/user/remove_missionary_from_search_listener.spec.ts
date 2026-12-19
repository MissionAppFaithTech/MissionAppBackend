import { MISSIONARY_SEARCH_REMOVAL_JOB_NAME } from '#constants/missionary_search'
import { AccountClosure } from '#enums/user/account_closure'
import { UserRole } from '#enums/user/user_role'
import AccountClosed from '#events/user/account_closed'
import RemoveMissionaryFromSearchListener from '#listeners/user/remove_missionary_from_search_listener'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { v7 as uuidv7 } from 'uuid'
import { test } from '@japa/runner'

async function findRemovalJob(userId: string) {
  const jobs = await searchIndexingQueue.getJobs(['waiting', 'active', 'completed'])
  return (
    jobs.find(
      (candidate) =>
        candidate.name === MISSIONARY_SEARCH_REMOVAL_JOB_NAME && candidate.data.id === userId
    ) ?? null
  )
}

test.group('RemoveMissionaryFromSearchListener', () => {
  test('enfileira a remoção do índice quando um missionário é desativado', async ({ assert }) => {
    const userId = uuidv7()

    await new RemoveMissionaryFromSearchListener().handle(
      new AccountClosed(userId, UserRole.MISSIONARY, AccountClosure.DEACTIVATED)
    )

    const job = await findRemovalJob(userId)
    assert.isNotNull(job)
    await job?.remove()
  })

  test('não enfileira nada quando a conta encerrada é de apoiador', async ({ assert }) => {
    const userId = uuidv7()

    await new RemoveMissionaryFromSearchListener().handle(
      new AccountClosed(userId, UserRole.SUPPORTER, AccountClosure.DELETED)
    )

    assert.isNull(await findRemovalJob(userId))
  })
})
