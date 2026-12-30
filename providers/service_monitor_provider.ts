import { SERVICE_CHECK_INTERVAL_MS, SERVICE_MEASURES_INTERVAL_MS } from '#constants/service_monitor'
import { sessionEngine } from '#services/auth/session/session_engine'
import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import { ServiceMeasures } from '#services/shared/service_measures'
import { ServiceMonitor } from '#services/shared/service_monitor'
import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'

/** Acompanha os dois Dragonfly enquanto o servidor HTTP está no ar (ADR-0051). */
export default class ServiceMonitorProvider {
  readonly #timers: NodeJS.Timeout[] = []

  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.singleton(
      ServiceMonitor,
      () =>
        new ServiceMonitor({
          main: async () => {
            const cache = await this.app.container.make(OptionalCacheClient)
            return cache.vitals()
          },
          sessionWriter: async () => {
            const { writer } = await sessionEngine()
            return writer.vitals()
          },
        })
    )
    this.app.container.singleton(
      ServiceMeasures,
      async (resolver) => new ServiceMeasures(await resolver.make(ServiceMonitor))
    )
  }

  async ready() {
    if (this.app.getEnvironment() !== 'web') return

    const monitor = await this.app.container.make(ServiceMonitor)
    const measures = await this.app.container.make(ServiceMeasures)
    this.#every(SERVICE_CHECK_INTERVAL_MS, () => monitor.check())
    this.#every(SERVICE_MEASURES_INTERVAL_MS, () => measures.report())
  }

  shutdown() {
    for (const timer of this.#timers) clearInterval(timer)
  }

  /** Repete `task`, sem começar outra enquanto a anterior não termina. */
  #every(intervalMs: number, task: () => Promise<void>) {
    let running = false
    const timer = setInterval(async () => {
      if (running) return
      running = true
      try {
        await task()
      } catch (error) {
        logger.warn({ err: error, event: 'service_monitor_failed' }, 'service monitor failed')
      } finally {
        running = false
      }
    }, intervalMs)
    timer.unref()
    this.#timers.push(timer)
  }
}
