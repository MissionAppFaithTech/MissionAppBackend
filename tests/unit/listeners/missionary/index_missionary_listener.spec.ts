import IndexMissionaryListener from '#listeners/missionary/index_missionary_listener'
import MissionaryApproved from '#events/missionary/missionary_approved'
import { MISSIONARY_INDEXING_JOB_NAME } from '#constants/missionary_search'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { v7 as uuidv7 } from 'uuid'
import { test } from '@japa/runner'

async function findEnqueuedJobById(userId: string) {
  const jobs = await searchIndexingQueue.getJobs(['waiting', 'active', 'completed'])
  return (
    jobs.find(
      (candidate) =>
        candidate.name === MISSIONARY_INDEXING_JOB_NAME &&
        'id' in candidate.data &&
        candidate.data.id === userId
    ) ?? null
  )
}

test.group('IndexMissionaryListener', () => {
  test('enfileira a indexação do aprovado apenas com id e fullName', async ({ assert }) => {
    const userId = uuidv7()

    await new IndexMissionaryListener().handle(new MissionaryApproved(userId, 'Missionário'))

    const job = await findEnqueuedJobById(userId)
    assert.deepEqual(job?.data, { id: userId, fullName: 'Missionário' })
    await job?.remove()
  })
})
