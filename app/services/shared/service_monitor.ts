import { SERVICE_DOWN, SERVICE_DOWN_ALERT_MS, SERVICE_SLOW } from '#constants/service_monitor'
import type { DragonflyVitals, VitalsProbe } from '#types/services/shared/service_monitor'
import { settleAll } from '#utils/settle_all'
import logger from '@adonisjs/core/services/logger'

/** O que se sabe de uma instância entre duas conferências. */
class WatchedService {
  readonly #name: string
  #failures: number[] = []
  #successes = 0
  #downSince?: number
  #downAlerted = false
  #slowSince?: number
  #slowAlerted = false
  #last?: { vitals: DragonflyVitals; latencyMs: number }

  constructor(name: string) {
    this.#name = name
  }

  /** Última resposta, enquanto a instância está no ar. */
  get measures() {
    const down = this.#downSince !== undefined
    return {
      up: !down,
      ...(down ? {} : { latencyMs: this.#last?.latencyMs, ...this.#last?.vitals }),
    }
  }

  failed(at: number, error: unknown): void {
    this.#successes = 0
    this.#slowSince = undefined
    this.#failures = [...this.#failures, at].filter((past) => at - past <= SERVICE_DOWN.withinMs)

    if (this.#downSince === undefined && this.#failures.length >= SERVICE_DOWN.failures) {
      this.#downSince = this.#failures[0]
      logger.warn({ err: error, ...this.#event('service_down') }, 'service down')
    }
    const downForMs = at - (this.#downSince ?? at)
    if (downForMs >= SERVICE_DOWN_ALERT_MS && !this.#downAlerted) {
      this.#downAlerted = true
      this.#alert('service_still_down', { downForMs })
    }
  }

  answered(at: number, vitals: DragonflyVitals, latencyMs: number): void {
    const before = this.#last?.vitals
    this.#last = { vitals, latencyMs }
    this.#successes += 1

    if (before) this.#compare(before, vitals)
    this.#followLatency(at, latencyMs)
    if (this.#downSince === undefined || this.#successes < SERVICE_DOWN.successesToReturn) return

    const downForMs = at - this.#downSince
    logger.info({ ...this.#event('service_back'), downForMs }, 'service back')
    this.#downSince = undefined
    this.#downAlerted = false
    this.#failures = []
  }

  #compare(before: DragonflyVitals, now: DragonflyVitals): void {
    if (now.uptimeSeconds < before.uptimeSeconds) {
      // NOTE: os totais voltam a zero junto com o processo
      this.#alert('service_restarted', { uptimeSeconds: now.uptimeSeconds })
      return
    }
    const evictedKeys = now.evictedKeys - before.evictedKeys
    if (evictedKeys > 0) this.#alert('service_lost_keys', { evictedKeys })
    const refusedWrites = now.refusedWrites - before.refusedWrites
    if (refusedWrites > 0) this.#alert('service_refused_writes', { refusedWrites })
  }

  #followLatency(at: number, latencyMs: number): void {
    if (latencyMs < SERVICE_SLOW.fromMs) {
      this.#slowSince = undefined
      this.#slowAlerted = false
      return
    }
    this.#slowSince ??= at
    if (this.#slowAlerted || at - this.#slowSince < SERVICE_SLOW.forMs) return
    this.#slowAlerted = true
    this.#alert('service_slow', { latencyMs })
  }

  #event = (event: string) => ({ event, service: this.#name })

  #alert(event: string, details: object): void {
    logger.error({ ...this.#event(event), alert: true, ...details }, event.replaceAll('_', ' '))
  }
}

/**
 * Acompanha os dois Dragonfly e avisa no log quando alguém precisa agir (ADR-0051). Só
 * observa: quem recusa ou libera um pedido confere o serviço por si, na hora.
 */
export class ServiceMonitor {
  readonly #watched: { probe: VitalsProbe; service: WatchedService; name: string }[]
  readonly #now: () => number

  constructor(probes: Record<string, VitalsProbe>, now: () => number = () => performance.now()) {
    this.#now = now
    this.#watched = Object.entries(probes).map(([name, probe]) => ({
      name,
      probe,
      service: new WatchedService(name),
    }))
  }

  /** Confere cada instância uma vez. Nunca rejeita. */
  async check(): Promise<void> {
    await settleAll(
      this.#watched.map(async ({ probe, service }) => {
        const start = this.#now()
        try {
          const vitals = await probe()
          const end = this.#now()
          service.answered(end, vitals, end - start)
        } catch (error) {
          service.failed(this.#now(), error)
        }
      })
    )
  }

  /** Últimas medidas de cada instância, sem dados de pessoas. */
  measures() {
    return Object.fromEntries(this.#watched.map(({ name, service }) => [name, service.measures]))
  }
}
