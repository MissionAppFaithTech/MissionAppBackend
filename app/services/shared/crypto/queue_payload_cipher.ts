import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'

export type SealedQueueJobData = {
  __sealedQueuePayload: string
}

export function isSealedQueuePayload(value: unknown): value is SealedQueueJobData {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).__sealedQueuePayload === 'string'
  )
}

/**
 * Cifra payloads sensíveis de filas BullMQ (e-mails privados, tokens de reset
 * de senha) com KMS Envelope Encryption + AAD amarrada a `(queueName, jobName)`
 * antes de gravar no DragonflyDB (ADR-0046).
 */
export async function sealQueuePayload<T extends object>(
  queueName: string,
  jobName: string,
  payload: T
): Promise<SealedQueueJobData> {
  const cipher = getKmsEnvelopeCipher()
  const token = await cipher.seal(
    'pii',
    `queue:${queueName}`,
    jobName,
    'payload',
    JSON.stringify(payload)
  )
  return { __sealedQueuePayload: token }
}

/**
 * Decifra um job BullMQ selado validando AAD (`queue:${queueName}:${jobName}:payload`).
 * Falha fechado caso o job tenha sido adulterado ou movido para outra fila/tipo.
 */
export async function openQueuePayload<T extends object>(
  queueName: string,
  jobName: string,
  rawData: SealedQueueJobData
): Promise<T> {
  const cipher = getKmsEnvelopeCipher()
  const json = await cipher.open(
    'pii',
    `queue:${queueName}`,
    jobName,
    'payload',
    rawData.__sealedQueuePayload
  )
  return JSON.parse(json) as T
}
