import { SIGNED_REQUESTS_WAIT_SECONDS } from '#constants/service_status'
import type { ServiceChecks, ServiceStatus } from '#types/services/shared/service_status'

/**
 * Diz o que funciona agora (ADR-0051). Uma réplica só sai do tráfego quando nada nela
 * funcionaria; a falta de um Dragonfly atinge todas as réplicas, e tirá-las do ar pararia
 * também as leituras.
 *
 * @param checks O que esta réplica encontrou.
 * @returns O estado de cada função.
 * @example
 * const { serves, functions } = serviceStatusOf(checks)
 */
export function serviceStatusOf(checks: ServiceChecks): ServiceStatus {
  // NOTE: com outra chave de recuperação, só esta réplica está errada: as outras têm a certa
  const serves = checks.database && checks.kms && checks.recoveryKeys
  const uptime = checks.mainDragonflyUptime
  const reopensInSeconds =
    serves && uptime !== null ? Math.max(0, SIGNED_REQUESTS_WAIT_SECONDS - uptime) : 0
  const signedOperations = serves && uptime !== null && reopensInSeconds === 0

  return {
    serves,
    functions: {
      publicPages: serves,
      reading: serves,
      signedOperations,
      signIn: signedOperations && checks.sessionWriter,
    },
    ...(reopensInSeconds > 0 ? { reopensInSeconds } : {}),
  }
}
