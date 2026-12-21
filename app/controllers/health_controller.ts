import cache from '#services/shared/cache/cache'
import { getKeyManagementProvider } from '#services/shared/crypto/kms/kms_factory'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

const KMS_HEALTH_CACHE_TTL_MS = 15_000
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

    const [database, redis, kms] = await Promise.all([
      db
        .rawQuery('SELECT 1')
        .then(() => true)
        .catch(() => false),
      cache.ping().catch(() => false),
      checkKmsHealth(),
    ])

    const checks = {
      database: database ? 'up' : 'down',
      redis: redis ? 'up' : 'down',
      kms: kms ? 'up' : 'down',
    }

    if (database && redis && kms) {
      return response.ok({ status: 'ok', checks })
    }

    return response.serviceUnavailable({ status: 'degraded', checks })
  }
}
