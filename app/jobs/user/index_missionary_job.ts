import type { MissionaryProfileCreatedPayload } from '#types/events/missionary/missionary_profile_created'
import type { UserRegisteredPayload } from '#types/events/user/user_registered'
import User from '#models/user'
import { MissionarySearchService } from '#services/search/missionary_search_service'

/** Conta ausente (excluída) ou desativada não pode estar no índice de busca. */
async function isGone(userId: string): Promise<boolean> {
  const user = await User.query().where('id', userId).select('id', 'deleted_at').first()
  return !user || user.deletedAt !== null
}

/**
 * Indexa um missionário no Elasticsearch — chamado pelo worker ao processar
 * um job da fila, nunca diretamente do request HTTP.
 *
 * Com mais de um worker, um job de indexação antigo pode terminar depois da
 * remoção de uma conta desativada (`remove-missionary`): por isso a conta é
 * conferida antes de indexar e de novo depois, quando o documento recém
 * gravado é retirado se a conta foi desativada no meio do caminho.
 *
 * @param payload Dados do usuário capturados no momento do cadastro.
 * @returns Nada — efeito colateral (indexação no Elasticsearch).
 * @example
 * await indexMissionary(job.data)
 */
export async function indexMissionary(
  payload: UserRegisteredPayload | MissionaryProfileCreatedPayload
): Promise<void> {
  if (await isGone(payload.id)) return

  const search = new MissionarySearchService()
  await search.index(payload.id, {
    fullName: payload.fullName,
    email: payload.email,
  })

  if (await isGone(payload.id)) await search.remove(payload.id)
}
