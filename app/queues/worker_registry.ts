import { PASSWORD_RESET_EMAIL_JOB_NAME } from '#constants/password_reset'
import { EMAIL_QUEUE_NAME } from '#constants/mail'
import { CATALOG_INDEXING_JOB_NAME } from '#constants/catalog_search'
import {
  MISSIONARY_INDEXING_JOB_NAME,
  MISSIONARY_SEARCH_REMOVAL_JOB_NAME,
} from '#constants/missionary_search'
import {
  DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME,
  EMAIL_CHANGED_EMAIL_JOB_NAME,
  PASSWORD_CHANGED_EMAIL_JOB_NAME,
} from '#constants/security_notification'
import { SEARCH_INDEXING_QUEUE_NAME } from '#constants/search'
import { WELCOME_EMAIL_JOB_NAME } from '#constants/welcome_email'
import { sendDonationSettingsUpdatedEmail } from '#jobs/financial_config/send_donation_settings_updated_email_job'
import { sendPasswordChangedEmail } from '#jobs/auth/send_password_changed_email_job'
import { sendPasswordResetEmail } from '#jobs/auth/send_password_reset_email_job'
import { indexCatalogItem } from '#jobs/catalog/index_catalog_item_job'
import { indexMissionary } from '#jobs/user/index_missionary_job'
import { removeMissionaryFromSearch } from '#jobs/user/remove_missionary_from_search_job'
import { sendEmailChangedEmail } from '#jobs/user/send_email_changed_email_job'
import { sendWelcomeEmail } from '#jobs/user/send_welcome_email_job'
import {
  DELETE_MEDIA_ASSETS_JOB_NAME,
  MEDIA_PROCESSING_QUEUE_NAME,
  PROCESS_MEDIA_ASSET_JOB_NAME,
} from '#constants/media_asset'
import { deleteMediaAssets } from '#jobs/media_asset/delete_media_assets_job'
import { processMediaAsset } from '#jobs/media_asset/process_media_asset_job'

/**
 * Trinca {fila, job, handler} — `any` no payload é proposital: cada `handle`
 * já vem fortemente tipado no seu próprio módulo (`PasswordResetRequestedPayload`,
 * etc); aqui a lista precisa ser heterogênea, então o tipo é apagado só
 * neste ponto de agregação, igual o próprio `Job<T = any>` do BullMQ faz.
 *
 * Mais de uma entrada pode compartilhar a mesma `queueName` (ex: todos os
 * emails da aplicação vivem na mesma fila `EMAIL_QUEUE_NAME` — ver
 * `app/constants/mail.ts` pro motivo) — `jobName` é o que diferencia qual
 * handler processa qual job dentro da fila compartilhada.
 */
type WorkerRegistryEntry = {
  queueName: string
  jobName: string
  handle: (payload: any) => Promise<void>
}

/**
 * Registro central das filas/jobs BullMQ consumidos por
 * `commands/queue_workers.ts`. Cada entrada aqui é a trinca {fila, job,
 * handler} que antes exigia um `commands/queue_*_worker.ts` dedicado —
 * adicionar um job novo é adicionar uma linha aqui, não criar um arquivo de
 * command novo.
 *
 * Não inclui `queue:refresh-tokens-cleanup` — aquele command também
 * *produz* seu próprio job repetível (cron) na inicialização, um papel
 * diferente de "só consumir uma fila que outra parte da aplicação alimenta",
 * que é o que as entradas aqui têm em comum.
 */
export const workerRegistry: WorkerRegistryEntry[] = [
  {
    queueName: EMAIL_QUEUE_NAME,
    jobName: PASSWORD_RESET_EMAIL_JOB_NAME,
    handle: sendPasswordResetEmail,
  },
  { queueName: EMAIL_QUEUE_NAME, jobName: WELCOME_EMAIL_JOB_NAME, handle: sendWelcomeEmail },
  {
    queueName: EMAIL_QUEUE_NAME,
    jobName: PASSWORD_CHANGED_EMAIL_JOB_NAME,
    handle: sendPasswordChangedEmail,
  },
  {
    queueName: EMAIL_QUEUE_NAME,
    jobName: EMAIL_CHANGED_EMAIL_JOB_NAME,
    handle: sendEmailChangedEmail,
  },
  {
    queueName: EMAIL_QUEUE_NAME,
    jobName: DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME,
    handle: sendDonationSettingsUpdatedEmail,
  },
  {
    queueName: SEARCH_INDEXING_QUEUE_NAME,
    jobName: MISSIONARY_INDEXING_JOB_NAME,
    handle: indexMissionary,
  },
  {
    queueName: SEARCH_INDEXING_QUEUE_NAME,
    jobName: MISSIONARY_SEARCH_REMOVAL_JOB_NAME,
    handle: removeMissionaryFromSearch,
  },
  {
    queueName: SEARCH_INDEXING_QUEUE_NAME,
    jobName: CATALOG_INDEXING_JOB_NAME,
    handle: indexCatalogItem,
  },
  {
    queueName: MEDIA_PROCESSING_QUEUE_NAME,
    jobName: PROCESS_MEDIA_ASSET_JOB_NAME,
    handle: processMediaAsset,
  },
  {
    queueName: MEDIA_PROCESSING_QUEUE_NAME,
    jobName: DELETE_MEDIA_ASSETS_JOB_NAME,
    handle: deleteMediaAssets,
  },
]
