import { sessionEngine } from '#services/auth/session/session_engine'
import optionalCache from '#services/shared/cache/optional_cache'
import { getKeyManagementProvider } from '#services/shared/crypto/kms/kms_factory'
import { settleAll } from '#utils/settle_all'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

const KMS_HEALTH_CACHE_TTL_MS = 15_000

/** Menor que o prazo comum de uma sonda (5 s), para ela receber o 503. */
const HEALTH_CHECK_TIMEOUT_MS = 2000

let lastKmsOkAt = 0

async function checkKmsHealth(): Promise<boolean> {
  const now = Date.now()
  if (now - lastKmsOkAt < KMS_HEALTH_CACHE_TTL_MS) {
    return true
  }

  try {
    await getKeyManagementProvider().healthCheck()
    lastKmsOkAt = now
    return true
  } catch {
    lastKmsOkAt = 0
    return false
  }
}

/** `false` só com a prova de que a chave é outra (ADR-0050). */
async function checkRecoveryKeys(): Promise<boolean> {
  const { sessions } = await sessionEngine()
  return sessions.sharesRecoveryKeys()
}

async function checkSessionWriter(): Promise<boolean> {
  try {
    const { writer } = await sessionEngine()
    await writer.ping()
    return true
  } catch {
    return false
  }
}

/**
 * Probes de liveness e readiness para deploy em VPS (Docker healthcheck) e
 * clusters multi-réplica Kubernetes / VKS (ADR-0046).
 */
export default class HealthController {
  async live({ response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    return response.ok({ status: 'ok' })
  }

  async ready({ response }: HttpContext) {
    response.header('Cache-Control', 'no-store')

    const [database, redis, kms, sessionWriter, recoveryKeys] = await settleAll([
      db
        .rawQuery('SELECT 1')
        .timeout(HEALTH_CHECK_TIMEOUT_MS)
        .then(() => true)
        .catch(() => false),
      // NOTE: a conexão que falha rápido: a comum espera o Dragonfly voltar, e a sonda
      // ficaria sem resposta justamente quando precisa avisar
      optionalCache.ping().catch(() => false),
      checkKmsHealth(),
      checkSessionWriter(),
      checkRecoveryKeys(),
    ])

    const checks = {
      database: database ? 'up' : 'down',
      redis: redis ? 'up' : 'down',
      kms: kms ? 'up' : 'down',
      sessionWriter: sessionWriter ? 'up' : 'down',
      recoveryKeys: recoveryKeys ? 'up' : 'down',
    }

    // NOTE: sem o escritor só o login e a renovação param (ADR-0049): tirar a réplica do
    // ar derrubaria também quem já entrou e as páginas públicas. O estado sai no corpo.
    // Com outra chave de recuperação, só esta réplica sai: as outras têm a certa.
    if (database && redis && kms && recoveryKeys) {
      return response.ok({ status: 'ok', checks })
    }

    return response.serviceUnavailable({ status: 'degraded', checks })
  }
}
