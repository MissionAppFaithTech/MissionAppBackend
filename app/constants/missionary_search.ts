/** Índice de missionários (busca por nome), sem o prefixo do ambiente (`searchIndexName`). */
export const MISSIONARY_SEARCH_INDEX = 'missionaries'

/** Nome do job dentro da fila única de indexação (`SEARCH_INDEXING_QUEUE_NAME`, ver `#constants/search`). */
export const MISSIONARY_INDEXING_JOB_NAME = 'index-missionary'

/** Nome do job que tira um missionário do índice (`SEARCH_INDEXING_QUEUE_NAME`). */
export const MISSIONARY_SEARCH_REMOVAL_JOB_NAME = 'remove-missionary'
