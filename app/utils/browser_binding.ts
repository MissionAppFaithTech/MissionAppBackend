import MissingBrowserBindingException from '#exceptions/auth/missing_browser_binding_exception'
import UnsignedRequestException from '#exceptions/auth/unsigned_request_exception'
import type { BrowserProof } from '#types/services/auth/session'
import type { RequestContext } from '#types/http/context'
import { isAuthenticatedBffRequest } from '#utils/client_ip'
import { browserBinding, keyThumbprint } from '#utils/session_secret'

/** Header com o SHA-256 da prova guardada no cookie do navegador. */
export const BROWSER_BINDING_HEADER = 'x-missionapp-browser-binding'
/**
 * Header com a impressão digital da chave que assinou o pedido. O site só o envia depois
 * de conferir a assinatura do navegador (ADR-0050).
 */
export const BROWSER_KEY_HEADER = 'x-missionapp-browser-key'
/** Header com a sessão a que a tela que fez o pedido pertence. */
export const SESSION_CONTEXT_HEADER = 'x-missionapp-context'

/**
 * Vínculo e contexto enviados pelo site com cada pedido de uma sessão.
 *
 * @param request Request atual.
 * @returns O vínculo e o contexto, ou `null` se algum falta ou está fora do formato.
 * @example
 * const proof = sessionProofOf(ctx.request)
 */
export function sessionProofOf(
  request: RequestContext
): { binding: Buffer; contextId: string } | null {
  const binding = browserBinding(request.header(BROWSER_BINDING_HEADER) ?? '')
  const contextId = request.header(SESSION_CONTEXT_HEADER)
  return binding && contextId ? { binding, contextId } : null
}

/**
 * Chave do navegador que assinou o pedido. Só vale vinda do servidor do site, que
 * confere a assinatura: de qualquer outro, o header é ignorado.
 *
 * @param request Request atual.
 * @returns 32 bytes, ou `null` se o pedido não chegou assinado.
 * @example
 * const browserKey = browserKeyOf(ctx.request)
 */
export function browserKeyOf(request: RequestContext): Buffer | null {
  if (!isAuthenticatedBffRequest(request)) return null
  return keyThumbprint(request.header(BROWSER_KEY_HEADER) ?? '')
}

/**
 * Sessão e navegador de um pedido assinado, para as rotas que agem sobre uma sessão sem
 * guard: renovar, conferir, retomar e sair.
 *
 * @param request Request atual.
 * @returns A prova, a chave e o contexto.
 * @throws {MissingBrowserBindingException} Falta a prova ou o contexto.
 * @throws {UnsignedRequestException} O pedido não chegou assinado.
 * @example
 * const { binding, browserKey, contextId } = signedSessionOrFail(ctx.request)
 */
export function signedSessionOrFail(request: RequestContext): BrowserProof & { contextId: string } {
  const proof = sessionProofOf(request)
  if (!proof) throw new MissingBrowserBindingException()
  return { ...proof, browserKey: browserKeyOrFail(request) }
}

/**
 * Navegador que está entrando, ainda sem sessão.
 *
 * @param request Request atual.
 * @returns A prova e a chave que a sessão nova vai exigir.
 * @throws {MissingBrowserBindingException} Prova ausente ou fora do formato.
 * @throws {UnsignedRequestException} O pedido não chegou assinado.
 * @example
 * const browser = signedBrowserOrFail(ctx.request)
 */
export function signedBrowserOrFail(request: RequestContext): BrowserProof {
  const binding = browserBinding(request.header(BROWSER_BINDING_HEADER) ?? '')
  if (!binding) throw new MissingBrowserBindingException()
  return { binding, browserKey: browserKeyOrFail(request) }
}

/**
 * @param request Request atual.
 * @returns Chave do navegador que assinou o pedido.
 * @throws {UnsignedRequestException} O pedido não chegou assinado.
 * @example
 * browserKeyOrFail(ctx.request)
 */
export function browserKeyOrFail(request: RequestContext): Buffer {
  const browserKey = browserKeyOf(request)
  if (!browserKey) throw new UnsignedRequestException()
  return browserKey
}
