import { MISSIONARY_SEARCH_REMOVAL_JOB_NAME } from '#constants/missionary_search'
import { AccountClosure } from '#enums/user/account_closure'
import { UserRole } from '#enums/user/user_role'
import type AccountClosed from '#events/user/account_closed'
import { searchIndexingQueue } from '#queues/search_indexing_queue'

/**
 * Enfileira a remoção do índice de busca só para o missionário desativado —
 * apoiadores nunca entram no índice de missionários.
 */
export default class RemoveMissionaryFromSearchListener {
  async handle(event: AccountClosed): Promise<void> {
    if (event.role !== UserRole.MISSIONARY || event.closure !== AccountClosure.DEACTIVATED) return

    await searchIndexingQueue.add(MISSIONARY_SEARCH_REMOVAL_JOB_NAME, { id: event.id })
  }
}
