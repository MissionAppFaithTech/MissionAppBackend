import { failFastConnection } from '#config/redis'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { validateSiteCertificateConfiguration } from '#utils/site_certificate'
import { validateRateLimitConfiguration } from '#services/shared/rate_limit/validate_rate_limit_config'
import env from '#start/env'
import { closeGracefully } from '#utils/close_gracefully'
import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'
import { Redis } from 'ioredis'

/**
 * Registra o `RateLimiter` com conexão própria ao Dragonfly: um limite que
 * demora ou falha não pode ficar na fila de comandos do cache geral (ADR-0047).
 * Em produção, impede o boot sem os segredos de que os limites dependem.
 */
export default class RateLimitProvider {
  #limiter?: RateLimiter

  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.singleton(RateLimiter, () => {
      this.#limiter = new RateLimiter(new Redis({ ...failFastConnection, lazyConnect: true }))
      return this.#limiter
    })
  }

  boot() {
    validateRateLimitConfiguration({
      nodeEnv: env.get('NODE_ENV'),
      appKey: env.get('APP_KEY').release(),
      bffSharedSecret: env.get('BFF_SHARED_SECRET'),
      rateLimitKey: env.get('AUTH_RATE_LIMIT_KEY')?.release(),
    })
    validateSiteCertificateConfiguration({
      nodeEnv: env.get('NODE_ENV'),
      certificateName: env.get('SITE_CERTIFICATE_NAME'),
      proxySecret: env.get('PROXY_SHARED_SECRET'),
      bffSharedSecret: env.get('BFF_SHARED_SECRET'),
    })
  }

  async shutdown() {
    const limiter = this.#limiter
    if (!limiter) return

    await closeGracefully({
      steps: [
        [
          {
            name: 'RateLimiter',
            close: async () => limiter.quit(),
            abort: () => limiter.disconnect(),
          },
        ],
      ],
      logger,
    })
  }
}
