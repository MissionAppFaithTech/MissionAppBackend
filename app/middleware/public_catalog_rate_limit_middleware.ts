import { handlePublicRead } from '#utils/public_read'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Leituras públicas dos catálogos usados no cadastro (agências e comunidades
 * de fé): limite e cache HTTP de `handlePublicRead` (ADR-0041, ADR-0045).
 * `catalog` separa o orçamento de cada catálogo, para que a busca em um não
 * esgote o outro na mesma tela. O IP vem de `resolveClientIp()`: o do usuário
 * repassado pelo BFF autenticado (ADR-0032) ou `request.ip()`.
 */
export default class PublicCatalogRateLimitMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { catalog: string }) {
    return handlePublicRead(
      ctx,
      next,
      `public_catalog:${options.catalog}`,
      'Muitas consultas ao catálogo. Tente novamente em instantes.'
    )
  }
}
