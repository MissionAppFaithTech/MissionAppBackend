import MissingBrowserBindingException from '#exceptions/auth/missing_browser_binding_exception'
import type { RequestContext } from '#types/http/context'
import { browserBinding } from '#utils/session_secret'

/** Header com o SHA-256 da prova guardada no cookie do navegador. */
export const BROWSER_BINDING_HEADER = 'x-missionapp-browser-binding'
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
 * O mesmo que `sessionProofOf`, para as rotas que agem sobre uma sessão sem guard.
 *
 * @param request Request atual.
 * @returns O vínculo e o contexto.
 * @throws {MissingBrowserBindingException} Falta um dos dois, ou o vínculo é inválido.
 * @example
 * const { binding, contextId } = sessionProofOrFail(ctx.request)
 */
export function sessionProofOrFail(request: RequestContext): {
  binding: Buffer
  contextId: string
} {
  const proof = sessionProofOf(request)
  if (!proof) throw new MissingBrowserBindingException()
  return proof
}

/**
 * Vínculo do navegador que está entrando, ainda sem sessão.
 *
 * @param request Request atual.
 * @returns 32 bytes do vínculo.
 * @throws {MissingBrowserBindingException} Header ausente ou fora do formato.
 * @example
 * const binding = browserBindingOrFail(ctx.request)
 */
export function browserBindingOrFail(request: RequestContext): Buffer {
  const binding = browserBinding(request.header(BROWSER_BINDING_HEADER) ?? '')
  if (!binding) throw new MissingBrowserBindingException()
  return binding
}
