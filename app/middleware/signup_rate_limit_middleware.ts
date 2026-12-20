import { resolveClientIp } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const SIGNUP_RATE_LIMIT_MAX_REQUESTS = 10
const SIGNUP_RATE_LIMIT_WINDOW_SECONDS = 60 * 60

/**
 * Limita por IP o cadastro público de missionário, que cria contas e também
 * itens de catálogo (agência e comunidade de fé) sem autenticação. O IP vem
 * de `resolveClientIp()`, como nos demais rate limits públicos. Rota sensível:
 * continua por IP mesmo com usuário logado (ADR-0045).
 */
export default class SignupRateLimitMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const limited = await rejectWhenOverLimit(ctx, {
      key: `rate_limit:missionary_signup:ip:${resolveClientIp(ctx.request)}`,
      maxRequests: SIGNUP_RATE_LIMIT_MAX_REQUESTS,
      windowSeconds: SIGNUP_RATE_LIMIT_WINDOW_SECONDS,
      message: 'Muitas tentativas de cadastro. Tente novamente mais tarde.',
    })

    return limited ? undefined : next()
  }
}
