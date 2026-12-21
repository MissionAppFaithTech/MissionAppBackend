import { handlePublicRead } from '#utils/public_read'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Leituras públicas dos perfis de apoiadores e missionários e de seus recursos
 * (área de doação, projeto de impacto, postagens): limite e cache HTTP de
 * `handlePublicRead` (ADR-0036, ADR-0045), num orçamento único.
 */
export default class PublicProfileRateLimitMiddleware {
  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    return handlePublicRead(
      ctx,
      next,
      'public_profile',
      'Muitas consultas a perfis públicos. Tente novamente em instantes.'
    )
  }
}
