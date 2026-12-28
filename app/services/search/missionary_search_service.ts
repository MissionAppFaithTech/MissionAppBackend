import { MISSIONARY_SEARCH_INDEX } from '#constants/missionary_search'
import searchClient from '#services/shared/search/search_client'
import { searchIndexName } from '#services/shared/search/search_index_name'

export type MissionaryDocument = {
  fullName: string
}

/**
 * Índice e busca de missionários no Elasticsearch, por nome — consumido pela
 * indexação assíncrona (`app/jobs/user/index_missionary_job.ts`, disparada
 * via evento `UserRegistered`) e, futuramente, por um endpoint de busca.
 *
 * Contém apenas campos públicos (`fullName`); PII confidencial como `email`
 * nunca entra no índice de busca (ADR-0046).
 */
export class MissionarySearchService {
  readonly #indexName = searchIndexName(MISSIONARY_SEARCH_INDEX)

  async #ensureIndex(): Promise<void> {
    await searchClient.ensureIndex(this.#indexName, {
      properties: {
        // `keyword` aninhado permite ordenar/agregar por nome exato além da
        // busca full-text — mesmo campo, dois usos.
        fullName: { type: 'text', fields: { keyword: { type: 'keyword' } } },
      },
    })
  }

  /**
   * Indexa (ou reindexa) um missionário.
   *
   * @param userId ID do usuário — usado como `_id` do documento; reindexar o
   *               mesmo usuário substitui o documento anterior por completo.
   * @param document Dados públicos buscáveis do missionário.
   * @returns Nada.
   * @example
   * await service.index(user.id, { fullName: user.fullName })
   */
  async index(userId: string, document: MissionaryDocument): Promise<void> {
    await this.#ensureIndex()
    await searchClient.index(this.#indexName, userId, document)
  }

  /**
   * Tira um missionário do índice — conta desativada não aparece em busca.
   * Documento ou índice ausente não é erro.
   *
   * @param userId ID do usuário (o `_id` do documento).
   * @returns Nada.
   * @example
   * await service.remove(user.id)
   */
  async remove(userId: string): Promise<void> {
    await searchClient.remove(this.#indexName, userId)
  }

  /**
   * Busca missionários pelo nome — full-text, tolera erro de digitação
   * (`fuzziness: 'AUTO'`) e palavra parcial.
   *
   * @param query Termo de busca.
   * @returns Missionários encontrados, em ordem de relevância.
   * @example
   * const results = await service.searchByName('joão')
   */
  async searchByName(query: string): Promise<MissionaryDocument[]> {
    await this.#ensureIndex()
    return searchClient.search<MissionaryDocument>(this.#indexName, {
      match: { fullName: { query, fuzziness: 'AUTO' } },
    })
  }
}
