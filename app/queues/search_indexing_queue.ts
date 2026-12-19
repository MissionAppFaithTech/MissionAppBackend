import { bullMQConnection } from '#config/redis'
import { QUEUE_RETRY_OPTIONS } from '#constants/queue'
import type { CATALOG_INDEXING_JOB_NAME } from '#constants/catalog_search'
import type {
  MISSIONARY_INDEXING_JOB_NAME,
  MISSIONARY_SEARCH_REMOVAL_JOB_NAME,
} from '#constants/missionary_search'
import { SEARCH_INDEXING_QUEUE_NAME } from '#constants/search'
import type { MissionaryProfileCreatedPayload } from '#types/events/missionary/missionary_profile_created'
import type { UserRegisteredPayload } from '#types/events/user/user_registered'
import type { MissionarySearchRemovalPayload } from '#types/jobs/user/remove_missionary_from_search'
import type { CatalogIndexingPayload } from '#types/services/catalog_indexing'
import { Queue } from 'bullmq'

/**
 * Fila de produção única, compartilhada por toda indexação no Elasticsearch
 * — ver `app/constants/search.ts` pro motivo de ser uma fila só em vez de
 * uma por tipo de modelo indexado. Os listeners de missionário e a reserva da
 * indexação de catálogos (`syncCatalogSearchAfterCommit`) usam esta mesma instância, só variando o
 * `job.name` no `.add()`.
 *
 * O tipo do payload é a união dos payloads de todo evento que hoje dispara
 * indexação — acrescente aqui (`| NovoEventoPayload`) ao adicionar a
 * indexação de um novo modelo.
 *
 * NameType é explicitado pois o BullMQ v6 não reduz mais sozinho o tipo
 * default de `job.name` quando `DataTypeOrJob` é uma união.
 */
export const searchIndexingQueue = new Queue<
  | UserRegisteredPayload
  | MissionaryProfileCreatedPayload
  | CatalogIndexingPayload
  | MissionarySearchRemovalPayload,
  void,
  | typeof MISSIONARY_INDEXING_JOB_NAME
  | typeof CATALOG_INDEXING_JOB_NAME
  | typeof MISSIONARY_SEARCH_REMOVAL_JOB_NAME
>(SEARCH_INDEXING_QUEUE_NAME, {
  connection: bullMQConnection,
  // NOTE: com o Elasticsearch fora do ar, a remoção de um desativado não pode se perder
  defaultJobOptions: QUEUE_RETRY_OPTIONS,
})
