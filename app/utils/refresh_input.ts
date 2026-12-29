import type { RefreshInput } from '#types/services/auth/session'
import { signedSessionOrFail } from '#utils/browser_binding'
import { refreshSessionValidator } from '#validators/user/refresh_session'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * O pacote de renovação que o site guarda no cookie, com o navegador que assinou o pedido.
 *
 * @param request Request atual.
 * @returns Os dados validados.
 * @throws {MissingBrowserBindingException} Falta a prova ou o contexto.
 * @throws {UnsignedRequestException} O pedido não chegou assinado.
 * @example
 * const issued = await sessions.refresh(await refreshInputOf(ctx.request))
 */
export async function refreshInputOf(request: HttpContext['request']): Promise<RefreshInput> {
  const payload = await request.validateUsing(refreshSessionValidator)
  return {
    userId: payload.sub,
    familyId: payload.fid,
    writerEpoch: payload.writerEpoch,
    generation: payload.generation,
    refreshToken: payload.refreshToken,
    ...signedSessionOrFail(request),
  }
}
