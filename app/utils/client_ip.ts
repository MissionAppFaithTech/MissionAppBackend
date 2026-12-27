import env from '#start/env'
import type { RequestContext } from '#types/http/context'
import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

/** Header com o IP do usuário final, enviado pelo BFF (Next.js). */
export const CLIENT_IP_HEADER = 'x-missionapp-client-ip'
/** Header com o segredo compartilhado que autentica o BFF. */
export const BFF_SECRET_HEADER = 'x-missionapp-bff-secret'
/** Header do BFF que marca uma leitura cacheada no servidor do site (`1`). */
export const SHARED_READ_HEADER = 'x-missionapp-shared-read'

function sameSecret(received: string, expected: string): boolean {
  // NOTE: compara digests de tamanho fixo — timingSafeEqual exige buffers do mesmo
  // tamanho e o tamanho do segredo não deve vazar pelo tempo de resposta.
  const a = createHash('sha256').update(received).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

function hasValidBffSecret(request: RequestContext, sharedSecret: string): boolean {
  const secret = request.header(BFF_SECRET_HEADER)
  return secret !== undefined && sameSecret(secret, sharedSecret)
}

function forwardedClientIp(request: RequestContext): string | undefined {
  const value = request.header(CLIENT_IP_HEADER)?.trim()
  return value && isIP(value) ? value : undefined
}

/**
 * Resolve o IP do usuário final para rate limits (ADR-0032). O frontend chama a
 * API a partir do servidor do BFF, então `request.ip()` seria o IP do BFF para
 * todos os usuários. Quando o BFF se autentica com `BFF_SHARED_SECRET`, o IP que
 * ele repassa em `x-missionapp-client-ip` é usado; caso contrário (segredo
 * ausente, divergente ou IP inválido), vale `request.ip()`.
 *
 * @param request Request atual.
 * @param sharedSecret Segredo esperado; padrão `BFF_SHARED_SECRET` (opcional).
 * @returns IP do usuário final, ou o IP da conexão quando o BFF não é confiável.
 * @example
 * await limiter.consume('login_ip', resolveClientIp(ctx.request))
 */
export function resolveClientIp(
  request: RequestContext,
  sharedSecret: string | undefined = env.get('BFF_SHARED_SECRET')
): string {
  if (!sharedSecret || !hasValidBffSecret(request, sharedSecret)) return request.ip()
  return forwardedClientIp(request) ?? request.ip()
}

/**
 * True quando a requisição foi autenticada pelo servidor do BFF com
 * `BFF_SHARED_SECRET` válido em `x-missionapp-bff-secret` (ADR-0032 / ADR-0046).
 * Usado pela proteção anti-downgrade Zero-Trust para impedir que um BFF
 * comprometido omita `x-client-type: web` e obtenha PII em texto claro.
 */
export function isAuthenticatedBffRequest(
  request: RequestContext,
  sharedSecret: string | undefined = env.get('BFF_SHARED_SECRET')
): boolean {
  return Boolean(sharedSecret && hasValidBffSecret(request, sharedSecret))
}

/**
 * True quando o servidor do site se identifica como leitura cacheada (`use
 * cache` do Next), compartilhada entre visitantes: segredo válido **e** o header
 * explícito (ADR-0047). A falta do IP do visitante não basta, porque também
 * acontece por erro de proxy.
 *
 * @param request Request atual.
 * @param sharedSecret Segredo esperado; padrão `BFF_SHARED_SECRET`.
 * @returns `true` quando a leitura conta no orçamento do servidor do site.
 * @example
 * const subject = isSharedSiteRead(ctx.request) ? 'site' : resolveClientIp(ctx.request)
 */
export function isSharedSiteRead(
  request: RequestContext,
  sharedSecret: string | undefined = env.get('BFF_SHARED_SECRET')
): boolean {
  return (
    request.header(SHARED_READ_HEADER) === '1' && isAuthenticatedBffRequest(request, sharedSecret)
  )
}
