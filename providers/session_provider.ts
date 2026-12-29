import { refreshWriterConnection } from '#config/redis'
import { REFRESH_INCIDENT_RECONCILE_INTERVAL_MS } from '#constants/auth_session'
import { RefreshWriter } from '#services/auth/session/refresh_writer'
import { accessTokenConfig, refreshRecoveryKeys } from '#services/auth/session/session_config'
import { SessionEngine, sessionEngine } from '#services/auth/session/session_engine'
import env from '#start/env'
import { closeGracefully } from '#utils/close_gracefully'
import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'
import { Redis } from 'ioredis'

function routingKey(): string {
  const key = env.get('REFRESH_ROUTING_KEY')?.release().trim()
  if (!key || key.length < 32) {
    throw new Error('REFRESH_ROUTING_KEY é obrigatória, com ao menos 32 caracteres aleatórios.')
  }
  return key
}

/**
 * Registra o motor de sessões, com conexão própria ao escritor (ADR-0049). O servidor
 * HTTP não sobe sem as chaves de sessão, e a cada poucos segundos conclui os
 * incidentes que uma queda deixou pela metade.
 */
export default class SessionProvider {
  #writer?: RefreshWriter
  #reconciler?: NodeJS.Timeout

  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.singleton(SessionEngine, () => {
      const config = accessTokenConfig()
      this.#writer = new RefreshWriter(
        new Redis({ ...refreshWriterConnection, lazyConnect: true }),
        {
          environment: env.get('NODE_ENV'),
          epoch: config.writerEpoch,
          routingKey: routingKey(),
        }
      )
      return new SessionEngine(this.#writer, config, refreshRecoveryKeys())
    })
  }

  boot() {
    if (this.app.getEnvironment() !== 'web') return
    accessTokenConfig()
    refreshRecoveryKeys()
    routingKey()
  }

  ready() {
    if (this.app.getEnvironment() !== 'web') return
    this.#reconciler = setInterval(
      () => void this.#reconcile(),
      REFRESH_INCIDENT_RECONCILE_INTERVAL_MS
    )
    this.#reconciler.unref()
  }

  async shutdown() {
    clearInterval(this.#reconciler)
    const writer = this.#writer
    if (!writer) return

    await closeGracefully({
      steps: [
        [
          {
            name: 'RefreshWriter',
            close: async () => writer.quit(),
            abort: () => writer.disconnect(),
          },
        ],
      ],
      logger,
    })
  }

  async #reconcile() {
    try {
      const { incidents } = await sessionEngine()
      await incidents.reconcile()
    } catch (error) {
      // NOTE: escritor ou banco fora do ar; a próxima execução tenta de novo
      logger.warn({ err: error, event: 'refresh_incident_reconcile_skipped' }, 'reconcile skipped')
    }
  }
}
