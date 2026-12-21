import { emailQueue, openEmailJobPayload } from '#queues/email_queue'
import type { EmailJobName, EmailJobPayloadMap } from '#queues/email_queue'
import { isSealedQueuePayload } from '#services/shared/crypto/queue_payload_cipher'
import type { Job } from 'bullmq'

type DecryptedEmailQueueMatch<Name extends EmailJobName> = {
  job: Job
  data: EmailJobPayloadMap[Name]
}

/**
 * Localiza um job na `emailQueue` verificando que o payload armazenado no
 * DragonflyDB está realmente selado (`__sealedQueuePayload: kms:v1:...`), sem
 * campos PII em claro, e devolve o job junto ao payload decifrado.
 */
export async function findEncryptedEmailJob<Name extends EmailJobName>(
  jobName: Name,
  predicate: (payload: EmailJobPayloadMap[Name]) => boolean
): Promise<DecryptedEmailQueueMatch<Name> | null> {
  const jobs = await emailQueue.getJobs(['waiting', 'active', 'completed'])

  for (const job of jobs) {
    if (job.name !== jobName) continue
    if (!isSealedQueuePayload(job.data)) {
      throw new Error(`Job "${jobName}" no DragonflyDB não estava cifrado!`)
    }
    const data = await openEmailJobPayload(jobName, job.data)
    if (predicate(data)) {
      return { job, data }
    }
  }

  return null
}
