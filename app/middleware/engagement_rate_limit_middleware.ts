import { resolveClientIp } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const ENGAGEMENT_RATE_LIMIT_PER_USER = 120
const ENGAGEMENT_RATE_LIMIT_WINDOW_SECONDS = 60

/**
 * Limita seguir/curtir por usuário (120/min): cliques normais nunca chegam
 * perto, mas um script alternando follow/unfollow não enche o banco de escritas.
 * Soma-se ao teto geral por usuário (ADR-0045). Deve rodar depois de `auth`;
 * sem usuário cai no IP.
 */
export default class EngagementRateLimitMiddleware {
  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    const userId = ctx.auth.user?.id
    const limited = await rejectWhenOverLimit(ctx, {
      key: userId
        ? `rate_limit:engagement:user:${userId}`
        : `rate_limit:engagement:ip:${resolveClientIp(ctx.request)}`,
      maxRequests: ENGAGEMENT_RATE_LIMIT_PER_USER,
      windowSeconds: ENGAGEMENT_RATE_LIMIT_WINDOW_SECONDS,
      message: 'Muitas ações em sequência. Tente novamente em instantes.',
    })

    return limited ? undefined : next()
  }
}
