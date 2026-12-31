import { getKeyManagementProvider } from '#services/shared/crypto/kms/kms_factory'
import db from '@adonisjs/lucid/services/db'
import { setTimeout as delay } from 'node:timers/promises'

const KMS_HEALTH_CACHE_TTL_MS = 15_000

/** Menor que o prazo comum de uma sonda (5 s), para ela receber a resposta. */
const HEALTH_CHECK_TIMEOUT_MS = 2000

let lastKmsOkAt = 0

/** O PostgreSQL responde a tempo. */
export function checkDatabase(): Promise<boolean> {
  const answered = db
    .rawQuery('SELECT 1')
    .timeout(HEALTH_CHECK_TIMEOUT_MS)
    .then(() => true)
    .catch(() => false)
  // NOTE: o prazo do driver não conta a espera por uma conexão nova, que com o banco travado
  // passa do prazo da sonda
  return Promise.race([answered, delay(HEALTH_CHECK_TIMEOUT_MS, false, { ref: false })])
}

/** O cofre de chaves responde, ou respondeu há poucos segundos. */
export async function checkKms(): Promise<boolean> {
  const now = Date.now()
  if (now - lastKmsOkAt < KMS_HEALTH_CACHE_TTL_MS) return true

  try {
    await getKeyManagementProvider().healthCheck()
    lastKmsOkAt = now
    return true
  } catch {
    lastKmsOkAt = 0
    return false
  }
}
