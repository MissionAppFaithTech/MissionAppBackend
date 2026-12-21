import User from '#models/user'
import { MissionarySearchService } from '#services/search/missionary_search_service'

export type MissionaryIndexingPayload = {
  id: string
  fullName: string
}

/** Conta ausente (excluída) ou desativada não pode estar no índice de busca. */
async function isGone(userId: string): Promise<boolean> {
  const user = await User.query().where('id', userId).select('id', 'deleted_at').first()
  return !user || user.deletedAt !== null
}

/**
 * Indexa um missionário no Elasticsearch — chamado pelo worker ao processar
 * um job da fila, nunca diretamente do request HTTP.
 *
 * Indexa apenas `fullName` (público); `email` privado nunca é enviado à fila
 * de busca nem armazenado no Elasticsearch (ADR-0046).
 */
export async function indexMissionary(payload: MissionaryIndexingPayload): Promise<void> {
  if (await isGone(payload.id)) return

  const search = new MissionarySearchService()
  await search.index(payload.id, {
    fullName: payload.fullName,
  })

  if (await isGone(payload.id)) await search.remove(payload.id)
}
