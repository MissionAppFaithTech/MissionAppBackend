import { USER_POLICY_BY_ROUTE } from '#constants/rate_limit'
import type { PacePolicyName } from '#constants/rate_limit'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const READ_METHODS = new Set(['GET', 'HEAD'])

/** Política da rota: a própria, `null` se ela já tem outra, ou a do tipo de método. */
function userPolicyFor(ctx: HttpContext): PacePolicyName | null {
  const name = String(ctx.route?.name)
  if (Object.hasOwn(USER_POLICY_BY_ROUTE, name)) return USER_POLICY_BY_ROUTE[name]
  return READ_METHODS.has(ctx.request.method()) ? 'user_read' : 'user_write'
}

/**
 * Limite do usuário autenticado (ADR-0047) **por userId**, nunca por IP: dois
 * usuários na mesma rede (Wi-Fi da igreja, NAT) não dividem orçamento, e o mesmo
 * usuário em dois aparelhos divide. Leituras, escritas, engajamento e uploads
 * contam separados. O usuário vem do `silent_auth` global; sem token válido a
 * requisição segue para os limites anônimos de cada rota.
 */
@inject()
export default class UserRateLimitMiddleware {
  constructor(private limiter: RateLimiter) {}

  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    const { user } = ctx.auth
    if (!user) return next()

    const policy = userPolicyFor(ctx)
    if (policy && (await rejectWhenOverLimit(ctx, this.limiter, policy, user.id))) return

    return next()
  }
}
