import { securityEmailDelaySeconds } from '#services/shared/email_delay'
// NOTE: abre a conexão com a fila ao ser importado: só a rota pode carregar este arquivo
import { queuedEmailDelaySeconds } from '#services/shared/email_queue_delay'
import { responseTotals } from '#services/shared/response_totals'
import { checkDatabase, checkKms } from '#services/shared/service_checks'
import { ServiceMeasures } from '#services/shared/service_measures'
import { ServiceMonitor } from '#services/shared/service_monitor'
import { prometheusText } from '#utils/prometheus_text'
import type { Metric } from '#utils/prometheus_text'
import { settleAll } from '#utils/settle_all'
import { inject } from '@adonisjs/core'
import { setTimeout as delay } from 'node:timers/promises'

/** Uma medida que demora não pode atrasar as outras: o Prometheus desiste em 10 s. */
const READING_TIMEOUT_MS = 2_000

/** `null` quando não há como saber agora. */
const known = <T>(reading: Promise<T>): Promise<T | null> =>
  Promise.race([reading.catch(() => null), delay(READING_TIMEOUT_MS, null, { ref: false })])

/** O que o Prometheus lê desta réplica (ADR-0055), sem dados de pessoas. */
@inject()
export class ServiceMetrics {
  constructor(
    protected monitor: ServiceMonitor,
    protected measures: ServiceMeasures
  ) {}

  async render(): Promise<string> {
    const dragonflies = Object.entries(this.monitor.measures())
    const mainIsUp = this.monitor.measures().main?.up ?? false
    const [database, kms, securityEmail, queuedEmail] = await settleAll([
      checkDatabase(),
      checkKms(),
      known(securityEmailDelaySeconds()),
      // NOTE: com o Dragonfly parado, a leitura da fila espera ele voltar
      mainIsUp ? known(queuedEmailDelaySeconds()) : null,
    ])
    const delays = [securityEmail, queuedEmail].filter((seconds) => seconds !== null)

    const perDragonfly = (
      name: string,
      type: Metric['type'],
      read: (measures: (typeof dragonflies)[number][1]) => number | undefined
    ): Metric => ({
      name: `missionapp_dragonfly_${name}`,
      type,
      samples: dragonflies.map(([service, measures]) => ({
        labels: { service },
        value: read(measures),
      })),
    })

    return prometheusText([
      {
        name: 'missionapp_service_up',
        type: 'gauge',
        samples: [
          { labels: { service: 'database' }, value: database },
          { labels: { service: 'kms' }, value: kms },
          ...dragonflies.map(([service, { up }]) => ({ labels: { service }, value: up })),
        ],
      },
      perDragonfly('latency_seconds', 'gauge', ({ latencyMs }) =>
        latencyMs === undefined ? undefined : latencyMs / 1000
      ),
      perDragonfly('uptime_seconds', 'gauge', ({ uptimeSeconds }) => uptimeSeconds),
      perDragonfly('memory_used_bytes', 'gauge', ({ usedMemory }) => usedMemory),
      perDragonfly('memory_max_bytes', 'gauge', ({ maxMemory }) => maxMemory),
      perDragonfly('evicted_keys_total', 'counter', ({ evictedKeys }) => evictedKeys),
      perDragonfly('refused_writes_total', 'counter', ({ refusedWrites }) => refusedWrites),
      {
        name: 'missionapp_email_delay_seconds',
        type: 'gauge',
        samples: [{ value: delays.length > 0 ? Math.max(...delays) : null }],
      },
      {
        name: 'missionapp_unconfirmed_account_locks',
        type: 'gauge',
        samples: [{ value: this.measures.unconfirmedLocks }],
      },
      {
        name: 'missionapp_http_responses_total',
        type: 'counter',
        samples: responseTotals.entries().map(([type, value]) => ({
          labels: { class: type },
          value,
        })),
      },
    ])
  }
}
