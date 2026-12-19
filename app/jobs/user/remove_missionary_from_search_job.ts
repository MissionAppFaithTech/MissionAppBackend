import { MissionarySearchService } from '#services/search/missionary_search_service'
import type { MissionarySearchRemovalPayload } from '#types/jobs/user/remove_missionary_from_search'

/**
 * Tira um missionário do índice de busca — chamado pelo worker ao processar
 * um job da fila, nunca diretamente do request HTTP. Idempotente: documento
 * ausente não é erro.
 *
 * @param payload Id do usuário (o `_id` do documento no índice).
 * @returns Nada — efeito colateral (remoção no Elasticsearch).
 * @example
 * await removeMissionaryFromSearch(job.data)
 */
export async function removeMissionaryFromSearch(
  payload: MissionarySearchRemovalPayload
): Promise<void> {
  await new MissionarySearchService().remove(payload.id)
}
