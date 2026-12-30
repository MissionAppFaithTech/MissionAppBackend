import { sessionEngine } from '#services/auth/session/session_engine'
import optionalCache from '#services/shared/cache/optional_cache'
import { checkDatabase, checkKms } from '#services/shared/service_checks'
import { serviceStatusOf } from '#services/shared/service_status'
import { settleAll } from '#utils/settle_all'
import type { HttpContext } from '@adonisjs/core/http'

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

const namesOf = (states: Record<string, boolean>) =>
  Object.fromEntries(Object.entries(states).map(([name, up]) => [name, up ? 'up' : 'down']))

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

    const [database, mainDragonflyUptime, kms, sessionWriter, recoveryKeys] = await settleAll([
      checkDatabase(),
      // NOTE: a conexão que falha rápido: a comum espera o Dragonfly voltar, e a sonda
      // ficaria sem resposta justamente quando precisa avisar
      optionalCache
        .vitals()
        .then(({ uptimeSeconds }) => uptimeSeconds)
        .catch(() => null),
      checkKms(),
      checkSessionWriter(),
      checkRecoveryKeys(),
    ])
    const { serves, functions, reopensInSeconds } = serviceStatusOf({
      database,
      mainDragonflyUptime,
      kms,
      sessionWriter,
      recoveryKeys,
    })
    const checks = {
      database,
      redis: mainDragonflyUptime !== null,
      kms,
      sessionWriter,
      recoveryKeys,
    }

    return response.status(serves ? 200 : 503).send({
      status: Object.values({ ...functions, ...checks }).every(Boolean) ? 'ok' : 'degraded',
      functions: namesOf(functions),
      ...(reopensInSeconds ? { reopensInSeconds } : {}),
      checks: namesOf(checks),
    })
  }
}
