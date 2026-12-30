import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import { sessionEngine } from '#services/auth/session/session_engine'
import { serviceCounters } from '#services/shared/service_counters'
import type { ServiceMonitor } from '#services/shared/service_monitor'
import { settleAll } from '#utils/settle_all'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'

/** `null` quando o serviço que saberia está fora do ar. */
const orNull = <T>(reading: Promise<T>): Promise<T | null> => reading.catch(() => null)

/** Há quantos segundos espera o e-mail de segurança mais atrasado; 0 sem atraso. */
async function emailDelaySeconds(): Promise<number> {
  const { rows } = await db.rawQuery<{ rows: { seconds: number }[] }>(
    `SELECT COALESCE(EXTRACT(EPOCH FROM clock_timestamp() - MIN(next_attempt_at)), 0)::integer
              AS seconds
       FROM security_notifications
      WHERE status = ? AND next_attempt_at <= clock_timestamp()`,
    [SecurityNotificationStatus.PENDING]
  )
  return rows[0].seconds
}

/** Leva para o log o que serve para acompanhar o sistema, sem dados de pessoas (ADR-0051). */
export class ServiceMeasures {
  readonly #monitor: ServiceMonitor
  /** Bloqueios já vistos na medida anterior: o reconciliador os resolve em segundos. */
  #lockedBefore = new Set<string>()

  constructor(monitor: ServiceMonitor) {
    this.#monitor = monitor
  }

  /** Mede e registra. Nunca rejeita: o que não pôde ser lido sai como `null`. */
  async report(): Promise<void> {
    const { writer } = await sessionEngine()
    const [sessions, holds, emailDelay] = await settleAll([
      orNull(writer.size()),
      orNull(writer.holds()),
      orNull(emailDelaySeconds()),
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
    if (unconfirmed > 0) {
      logger.error(
        { event: 'account_lock_unconfirmed', alert: true, accounts: unconfirmed },
        'account lock unconfirmed'
      )
    }
    this.#lockedBefore = locked
  }
}
