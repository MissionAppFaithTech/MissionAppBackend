import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import { accessTokenConfig } from '#services/auth/session/session_config'
import { sessionEngine } from '#services/auth/session/session_engine'
import router from '@adonisjs/core/services/router'
import { BROWSER_BINDING_HEADER, SESSION_CONTEXT_HEADER } from '#utils/browser_binding'
import { proofDigestOf } from '#tests/helpers/session_engine_helper'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import { newRefreshSecret } from '#utils/session_secret'
import env from '#start/env'
import type { IssuedSession } from '#types/services/auth/session'
import type { ApiClient, ApiRequest } from '@japa/api-client'
import { jwtVerify } from 'jose'

/** Vínculo que o site enviaria por um navegador novo. */
export const newBrowserBinding = () => proofDigestOf(newRefreshSecret())

/** O navegador que faz todos os pedidos de teste que não informam outro. */
const DEFAULT_BINDING = newBrowserBinding()

function sentHeader(request: ApiRequest, name: string): string | undefined {
  return (request.request as unknown as { get(name: string): string | undefined }).get(name)
}

/** Contexto da sessão dona do token, que o site conhece pelo próprio cookie. */
async function contextOf(authorization: string | undefined): Promise<string | undefined> {
  const { keys, activeKid } = accessTokenConfig()
  try {
    // Um acesso já vencido também tem contexto: o relógio daqui não o recusa
    const { payload } = await jwtVerify(
      String(authorization).replace(/^Bearer /, ''),
      keys.get(activeKid)!,
      { currentDate: new Date(0) }
    )
    return String(payload.ctx)
  } catch {
    return undefined
  }
}

/**
 * Faz o cliente de testes agir como o servidor do site: todo pedido leva o vínculo do
 * navegador e, com um access token, o contexto da sessão dele. Um header já informado
 * pelo teste prevalece.
 */
export async function actAsSite(request: ApiRequest): Promise<void> {
  if (!sentHeader(request, BROWSER_BINDING_HEADER)) {
    request.header(BROWSER_BINDING_HEADER, DEFAULT_BINDING)
  }
  const contextId = await contextOf(sentHeader(request, 'Authorization'))
  if (contextId && !sentHeader(request, SESSION_CONTEXT_HEADER)) {
    request.header(SESSION_CONTEXT_HEADER, contextId)
  }
}

/** Headers das rotas exclusivas do site, para a sessão `issued`. */
export function siteHeaders(
  { session }: { session: Pick<IssuedSession['session'], 'contextId'> },
  binding = DEFAULT_BINDING
): Record<string, string> {
  return {
    [BFF_SECRET_HEADER]: String(env.get('BFF_SHARED_SECRET')),
    [BROWSER_BINDING_HEADER]: binding,
    [SESSION_CONTEXT_HEADER]: session.contextId,
  }
}

/** Corpo de `POST /auth/refresh` para a sessão `issued`. */
export function refreshBody({ session, refreshToken }: IssuedSession) {
  const { sub, fid, writerEpoch, generation } = session
  return { sub, fid, writerEpoch, generation, refreshToken }
}

/**
 * Escritor das sessões fora do ar na hora de encerrá-las.
 *
 * @returns Volta o escritor ao normal.
 */
export async function failSessionRemoval(): Promise<() => void> {
  const { writer } = await sessionEngine()
  const original = writer.remove
  writer.remove = async () => {
    throw new AuthUnavailableException()
  }
  return () => {
    writer.remove = original
  }
}

/** Pede ao servidor a renovação da sessão `issued`, como o site faria. */
export function refreshAs(client: ApiClient, issued: IssuedSession, binding?: string) {
  return client
    .post(router.builder().make('v1.auth.refresh_tokens.store')!)
    .headers(siteHeaders(issued, binding))
    .json(refreshBody(issued))
}
