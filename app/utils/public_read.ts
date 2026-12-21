import { isBffServerRequest, resolveClientIp } from '#utils/client_ip'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import type { RateLimitRule } from '#utils/rate_limit'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const PUBLIC_READ_LIMIT_PER_IP = 1500
const PUBLIC_READ_LIMIT_BFF_SERVER = 1500
const PUBLIC_READ_WINDOW_SECONDS = 60

/** Cache curto para CDN/navegador: só em respostas anônimas de sucesso. */
const PUBLIC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=60'
const PRIVATE_CACHE_CONTROL = 'private, no-store'
const NO_STORE = 'no-store'

/**
 * Regras das leituras públicas (ADR-0045), compartilhadas pelos middlewares de
 * perfil público e de catálogo:
 *
 * - **Logado:** sem limite por IP aqui (conta no teto por userId) e resposta
 *   `private, no-store`, porque pode trazer estado do leitor (`isLiked`, dono
 *   vendo o próprio conteúdo).
 * - **Servidor do BFF sem IP de usuário** (ADR-0036): orçamento próprio de
 *   1500/min por `scope`.
 * - **Anônimo:** 1500/min por IP e `scope` — teto alto, só contra abuso e
 *   scraping, porque centenas de visitantes dividem o mesmo IP em cultos e
 *   eventos. Sucesso sai `public` com cache curto; erro sai `no-store`.
 *
 * `Vary: Authorization` impede que um cache compartilhado entregue a resposta
 * anônima a quem está logado, ou o contrário.
 *
 * @param ctx Contexto da requisição.
 * @param next Próximo middleware.
 * @param scope Orçamento do limite (`public_profile`, `public_catalog:<catálogo>`).
 * @param message Mensagem do 429.
 */
export async function handlePublicRead(
  ctx: HttpContext,
  next: NextFn,
  scope: string,
  message: string
) {
  ctx.response.append('Vary', 'Authorization')

  if (ctx.auth.user) {
    await next()
    ctx.response.header('Cache-Control', PRIVATE_CACHE_CONTROL)
    return
  }

  if (await rejectWhenOverLimit(ctx, anonymousRule(ctx, scope, message))) {
    ctx.response.header('Cache-Control', NO_STORE)
    return
  }

  await respondPublicly(ctx, next)
}

function anonymousRule(ctx: HttpContext, scope: string, message: string): RateLimitRule {
  const fromBffServer = isBffServerRequest(ctx.request)

  return {
    key: fromBffServer
      ? `rate_limit:${scope}:bff_server`
      : `rate_limit:${scope}:ip:${resolveClientIp(ctx.request)}`,
    maxRequests: fromBffServer ? PUBLIC_READ_LIMIT_BFF_SERVER : PUBLIC_READ_LIMIT_PER_IP,
    windowSeconds: PUBLIC_READ_WINDOW_SECONDS,
    message,
  }
}

/**
 * Só o sucesso anônimo é cacheável; um 404 ou 422 não deve ficar em cache.
 * Respeita um `Cache-Control` já definido explicitamente pelo controller
 * (ex.: dados públicos de doação usam `no-store, private` por integridade de
 * pagamento — ADR-0046).
 */
async function respondPublicly(ctx: HttpContext, next: NextFn) {
  try {
    await next()
  } catch (error) {
    ctx.response.header('Cache-Control', NO_STORE)
    throw error
  }

  const status = ctx.response.getStatus()
  if (status >= 300) {
    ctx.response.header('Cache-Control', NO_STORE)
    return
  }

  if (!ctx.response.getHeader('cache-control')) {
    ctx.response.header('Cache-Control', PUBLIC_CACHE_CONTROL)
  }
}
