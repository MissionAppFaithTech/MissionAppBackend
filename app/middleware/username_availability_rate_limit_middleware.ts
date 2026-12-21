import { resolveClientIp } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const USERNAME_AVAILABILITY_RATE_LIMIT_MAX_REQUESTS = 20
const USERNAME_AVAILABILITY_RATE_LIMIT_WINDOW_SECONDS = 60

/** Limita por IP a consulta de username do cadastro: rota sensível (ADR-0045). */
export default class UsernameAvailabilityRateLimitMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const limited = await rejectWhenOverLimit(ctx, {
      key: `rate_limit:username_availability:ip:${resolveClientIp(ctx.request)}`,
      maxRequests: USERNAME_AVAILABILITY_RATE_LIMIT_MAX_REQUESTS,
      windowSeconds: USERNAME_AVAILABILITY_RATE_LIMIT_WINDOW_SECONDS,
      message:
        'Muitas tentativas para consultar disponibilidade de username. Tente novamente em instantes.',
    })

    return limited ? undefined : next()
  }
}
