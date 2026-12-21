import { resolveClientIp } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const ENVELOPE_KEY_RATE_LIMIT_MAX_REQUESTS = 120
const ENVELOPE_KEY_RATE_LIMIT_WINDOW_SECONDS = 60

/**
 * Limita por IP a leitura da chave pública de envelope (`GET /api/v1/security/envelope-key`),
 * protegendo contra flood sem atrapalhar browsers com cache HTTP de 5 min (ADR-0046).
 */
export default class EnvelopeKeyRateLimitMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const limited = await rejectWhenOverLimit(ctx, {
      key: `rate_limit:security_envelope_key:ip:${resolveClientIp(ctx.request)}`,
      maxRequests: ENVELOPE_KEY_RATE_LIMIT_MAX_REQUESTS,
      windowSeconds: ENVELOPE_KEY_RATE_LIMIT_WINDOW_SECONDS,
      message: 'Muitas requisições à chave pública de criptografia. Tente novamente em instantes.',
    })

    return limited ? undefined : next()
  }
}
