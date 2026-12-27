import type { PublicReadPolicyName } from '#constants/rate_limit'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { isSharedSiteRead } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import { visitorIpOf } from '#utils/rate_limit_subject'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/** Cache curto para CDN/navegador: só em respostas anônimas de sucesso. */
const PUBLIC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=60'
const PRIVATE_CACHE_CONTROL = 'private, no-store'
const NO_STORE = 'no-store'
/** Orçamento único, por operação, das leituras cacheadas no servidor do site. */
const SITE_SUBJECT = 'site'

/**
 * Limite e cache HTTP das leituras públicas (ADR-0045, ADR-0047). Cada
 * operação (perfil, publicações, doação, cada catálogo) tem o próprio
 * orçamento, para que esgotar uma não derrube a outra:
 *
 * - **Logado:** sem limite por IP aqui (conta em `user_read`) e resposta
 *   `private, no-store`, porque pode trazer estado do leitor (`isLiked`, dono
 *   vendo o próprio conteúdo).
 * - **Leitura cacheada do servidor do site:** orçamento próprio, separado dos IPs.
 * - **Anônimo:** por IP. Sucesso sai `public` com cache curto; erro, `no-store`.
 *
 * `Vary: Authorization` impede que um cache compartilhado entregue a resposta
 * anônima a quem está logado, ou o contrário.
 */
@inject()
export default class PublicReadMiddleware {
  constructor(private limiter: RateLimiter) {}

  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @param policy Operação pública a que a rota pertence.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn, policy: PublicReadPolicyName) {
    ctx.response.append('Vary', 'Authorization')

    if (ctx.auth.user) {
      await next()
      ctx.response.header('Cache-Control', PRIVATE_CACHE_CONTROL)
      return
    }

    const subject = isSharedSiteRead(ctx.request) ? SITE_SUBJECT : visitorIpOf(ctx.request)
    if (await rejectWhenOverLimit(ctx, this.limiter, policy, subject)) return

    await this.#respondPublicly(ctx, next)
  }

  /**
   * Só o sucesso anônimo é cacheável; um 404 ou 422 não deve ficar em cache.
   * Respeita um `Cache-Control` já definido explicitamente pelo controller
   * (ex.: dados públicos de doação usam `no-store, private` por integridade de
   * pagamento — ADR-0046).
   */
  async #respondPublicly(ctx: HttpContext, next: NextFn) {
    try {
      await next()
    } catch (error) {
      ctx.response.header('Cache-Control', NO_STORE)
      throw error
    }

    if (ctx.response.getStatus() >= 300) {
      ctx.response.header('Cache-Control', NO_STORE)
      return
    }

    if (!ctx.response.getHeader('cache-control')) {
      ctx.response.header('Cache-Control', PUBLIC_CACHE_CONTROL)
    }
  }
}
