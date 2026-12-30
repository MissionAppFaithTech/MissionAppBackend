import { MISSIONARY_INDEXING_JOB_NAME } from '#constants/missionary_search'
import type MissionaryApproved from '#events/missionary/missionary_approved'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { dragonflyMemory } from '#services/shared/dragonfly_memory'

/**
 * Inclui o missionário na busca por nome só depois da aprovação (ADR-0048).
 * Envia apenas campos públicos (`id`, `fullName`), sem `email` (ADR-0046).
 */
export default class IndexMissionaryListener {
  async handle(event: MissionaryApproved): Promise<void> {
    // NOTE: a auditoria guarda a aprovação, e o `PostponedJobsService` a retoma
    if (dragonflyMemory.postponing) return

    await searchIndexingQueue.add(MISSIONARY_INDEXING_JOB_NAME, {
      id: event.id,
      fullName: event.fullName,
    })
  }
}
