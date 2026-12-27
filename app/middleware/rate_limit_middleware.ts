import type { RateLimitPolicyName } from '#constants/rate_limit'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import { rateLimitSubjectOf } from '#utils/rate_limit_subject'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Aplica políticas de limite à rota (ADR-0047), na ordem dada, e para na
 * primeira recusa. Fica antes do trabalho caro (abrir envelope, conferir
 * senha), para que a recusa não custe nada. As políticas por e-mail e por
 * código leem o corpo e por isso vêm depois de `unsealPiiEnvelope`.
 */
@inject()
export default class RateLimitMiddleware {
  constructor(private limiter: RateLimiter) {}

  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @param policies Políticas da tabela, em ordem.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn, policies: RateLimitPolicyName[]) {
    for (const policy of policies) {
      const subject = await rateLimitSubjectOf(ctx, policy)
      // NOTE: sem o valor (navegador não identificado, e-mail inválido) sobra o
      // limite por IP, e a validação da rota responde pelo campo que falta
      if (subject === undefined) continue
      if (await rejectWhenOverLimit(ctx, this.limiter, policy, subject)) return
    }

    return next()
  }
}
