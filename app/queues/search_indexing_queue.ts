import { bullMQConnection } from '#config/redis'
import { QUEUE_RETRY_OPTIONS } from '#constants/queue'
import type { CATALOG_INDEXING_JOB_NAME } from '#constants/catalog_search'
import type {
  MISSIONARY_INDEXING_JOB_NAME,
  MISSIONARY_SEARCH_REMOVAL_JOB_NAME,
} from '#constants/missionary_search'
import { SEARCH_INDEXING_QUEUE_NAME } from '#constants/search'
import type { MissionaryIndexingPayload } from '#jobs/user/index_missionary_job'
import type { MissionarySearchRemovalPayload } from '#types/jobs/user/remove_missionary_from_search'
import type { CatalogIndexingPayload } from '#types/services/catalog_indexing'
import { Queue } from 'bullmq'

/**
 * Fila de produção única, compartilhada por toda indexação no Elasticsearch.
 * Recebe apenas dados públicos de busca (`id`, `fullName`, catálogos) — nunca
 * PII confidencial como `email` (ADR-0046).
 */
export const searchIndexingQueue = new Queue<
  MissionaryIndexingPayload | CatalogIndexingPayload | MissionarySearchRemovalPayload,
  void,
  | typeof MISSIONARY_INDEXING_JOB_NAME
  | typeof CATALOG_INDEXING_JOB_NAME
  | typeof MISSIONARY_SEARCH_REMOVAL_JOB_NAME
>(SEARCH_INDEXING_QUEUE_NAME, {
  connection: bullMQConnection,
  // NOTE: com o Elasticsearch fora do ar, a remoção de um desativado não pode se perder
  defaultJobOptions: QUEUE_RETRY_OPTIONS,
})
