import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const USER_RATE_LIMIT_PER_MINUTE = 700
const USER_RATE_LIMIT_WINDOW_SECONDS = 60

/**
 * Teto geral do usuário autenticado (ADR-0045): 700 requisições por minuto
 * **por userId**, nunca por IP — dois usuários na mesma rede (Wi-Fi da igreja,
 * NAT) não dividem orçamento, e o mesmo usuário em dois aparelhos divide.
 * Cobre navegação, interações e o polling de 3 s do frontend enquanto as
 * imagens processam. O usuário vem do `silent_auth` global; sem token válido
 * a requisição segue para os limites anônimos de cada rota.
 */
export default class UserRateLimitMiddleware {
  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    const userId = ctx.auth.user?.id
    if (!userId) return next()

    const limited = await rejectWhenOverLimit(ctx, {
      key: `rate_limit:user:${userId}`,
      maxRequests: USER_RATE_LIMIT_PER_MINUTE,
      windowSeconds: USER_RATE_LIMIT_WINDOW_SECONDS,
      message: 'Muitas requisições em sequência. Tente novamente em instantes.',
    })

    return limited ? undefined : next()
  }
}
