import { bullMQConnection } from '#config/redis'
import { EMAIL_QUEUE_NAME } from '#constants/mail'
import { SENSITIVE_QUEUE_JOB_OPTIONS } from '#constants/queue'
import type { SECURITY_NOTIFICATION_EMAIL_JOB_NAME } from '#constants/security_notification'
import type { WELCOME_EMAIL_JOB_NAME } from '#constants/welcome_email'
import {
  isSealedQueuePayload,
  openQueuePayload,
  sealQueuePayload,
} from '#services/shared/crypto/queue_payload_cipher'
import type { SealedQueueJobData } from '#services/shared/crypto/queue_payload_cipher'
import type { UserRegisteredPayload } from '#types/events/user/user_registered'
import type { SecurityNotificationJobPayload } from '#types/services/security_notification/security_notification'
import { Queue } from 'bullmq'
import type { JobsOptions } from 'bullmq'

export type EmailJobPayloadMap = {
  [WELCOME_EMAIL_JOB_NAME]: UserRegisteredPayload
  [SECURITY_NOTIFICATION_EMAIL_JOB_NAME]: SecurityNotificationJobPayload
}

export type EmailJobName = keyof EmailJobPayloadMap

/**
 * Fila de produção única, compartilhada por todo email da aplicação.
 * Todos os jobs trafegam cifrados via KMS Envelope Encryption (`SealedQueueJobData`)
 * e são removidos imediatamente do DragonflyDB ao concluir ou falhar (ADR-0046).
 */
export const emailQueue = new Queue<SealedQueueJobData, void, EmailJobName>(EMAIL_QUEUE_NAME, {
  connection: bullMQConnection,
  // NOTE: falha transitória do SMTP retenta até 5x com backoff, mas limpa imediatamente
  // após conclusão ou falha final para não reter PII/tokens no DragonflyDB.
  defaultJobOptions: SENSITIVE_QUEUE_JOB_OPTIONS,
})

/**
 * Cifra o payload do e-mail com AAD `(email, jobName)` e enfileira no DragonflyDB.
 * `options` substitui os padrões da fila (ex.: `jobId` e tentativa única dos avisos).
 */
export async function enqueueEmailJob<Name extends EmailJobName>(
  jobName: Name,
  payload: EmailJobPayloadMap[Name],
  options?: JobsOptions
): Promise<void> {
  const sealed = await sealQueuePayload(EMAIL_QUEUE_NAME, jobName, payload)
  await emailQueue.add(jobName, sealed, options)
}

/**
 * Decifra o payload selado de um job de `emailQueue` (usado pelo worker e por
 * testes funcionais que auditam a fila).
 */
export async function openEmailJobPayload<Name extends EmailJobName>(
  jobName: Name,
  rawData: unknown
): Promise<EmailJobPayloadMap[Name]> {
  if (!isSealedQueuePayload(rawData)) {
    throw new Error(`Job de email "${jobName}" sem envelope cifrado esperado.`)
  }
  return openQueuePayload<EmailJobPayloadMap[Name]>(EMAIL_QUEUE_NAME, jobName, rawData)
}
