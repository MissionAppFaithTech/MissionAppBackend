import { sessionEngine } from '#services/auth/session/session_engine'
import { securityEmailDelaySeconds } from '#services/shared/email_delay'
import { serviceCounters } from '#services/shared/service_counters'
import type { ServiceMonitor } from '#services/shared/service_monitor'
import { settleAll } from '#utils/settle_all'
import logger from '@adonisjs/core/services/logger'

/** `null` quando o serviço que saberia está fora do ar. */
const orNull = <T>(reading: Promise<T>): Promise<T | null> => reading.catch(() => null)

/** Leva para o log o que serve para acompanhar o sistema, sem dados de pessoas (ADR-0051). */
export class ServiceMeasures {
  readonly #monitor: ServiceMonitor
  /** Bloqueios já vistos na medida anterior: o reconciliador os resolve em segundos. */
  #lockedBefore = new Set<string>()
  #unconfirmedLocks = 0

  constructor(monitor: ServiceMonitor) {
    this.#monitor = monitor
  }

  /** Contas bloqueadas sem a confirmação do banco, na última medida. */
  get unconfirmedLocks(): number {
    return this.#unconfirmedLocks
  }

  /** Mede e registra. Nunca rejeita: o que não pôde ser lido sai como `null`. */
  async report(): Promise<void> {
    const { writer } = await sessionEngine()
    const [sessions, holds, emailDelay] = await settleAll([
      orNull(writer.size()),
      orNull(writer.holds()),
      orNull(securityEmailDelaySeconds()),
    ])
    logger.info(
      {
        event: 'service_measures',
        services: this.#monitor.measures(),
        sessions,
        lockedAccounts: holds?.length ?? null,
        emailDelaySeconds: emailDelay,
        counts: serviceCounters.take(),
      },
      'service measures'
    )

    const locked = new Set(holds?.map(({ incidentId }) => incidentId))
    const unconfirmed = [...locked].filter((incident) => this.#lockedBefore.has(incident)).length
    this.#unconfirmedLocks = unconfirmed
    if (unconfirmed > 0) {
      logger.error(
        { event: 'account_lock_unconfirmed', alert: true, accounts: unconfirmed },
        'account lock unconfirmed'
      )
    }
    this.#lockedBefore = locked
  }
}
