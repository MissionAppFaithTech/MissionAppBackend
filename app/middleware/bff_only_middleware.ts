import BffOnlyException from '#exceptions/auth/bff_only_exception'
import { isAuthenticatedBffRequest } from '#utils/client_ip'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Restringe a rota ao servidor do site, autenticado por `BFF_SHARED_SECRET`
 * (ADR-0032). Para rotas internas, que não fazem parte da API pública.
 */
export default class BffOnlyMiddleware {
  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @throws {BffOnlyException} Segredo ausente ou incorreto.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    if (!isAuthenticatedBffRequest(ctx.request)) throw new BffOnlyException()
    return next()
  }
}
