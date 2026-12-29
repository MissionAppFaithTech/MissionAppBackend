import { ACCESS_TTL_SECONDS } from '#constants/auth_session'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import { accessTokenConfig } from '#services/auth/session/session_config'
import { sessionEngine } from '#services/auth/session/session_engine'
import router from '@adonisjs/core/services/router'
import {
  BROWSER_BINDING_HEADER,
  BROWSER_KEY_HEADER,
  SESSION_CONTEXT_HEADER,
} from '#utils/browser_binding'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import type { PublicEnvelopeKeyDescriptor } from '#services/shared/crypto/security_envelope_service'
import { routeFor } from '#tests/helpers/route_rules_helper'
import { ageSession } from '#tests/helpers/refresh_writer_helper'
import { proofDigestOf } from '#tests/helpers/session_engine_helper'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import { newRefreshSecret } from '#utils/session_secret'
import env from '#start/env'
import type { IssuedSession } from '#types/services/auth/session'
import type { ApiClient, ApiRequest } from '@japa/api-client'
import { CompactEncrypt, importJWK, jwtVerify } from 'jose'
import { createHash, randomUUID } from 'node:crypto'

/** Vínculo que o site enviaria por um navegador novo. */
export const newBrowserBinding = () => proofDigestOf(newRefreshSecret())

/** Impressão digital da chave de um navegador de teste: cada vínculo tem sempre a mesma. */
export const browserKeyFor = (binding: string) =>
  createHash('sha256').update(`chave de ${binding}`).digest('base64url')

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

type Form = Record<string, unknown>

/** Formulário cifrado como o navegador faria, com a chave pública da API. */
export async function sealForm(
  key: PublicEnvelopeKeyDescriptor,
  { purpose, boundTo, data }: { purpose: string; boundTo?: string; data: Form }
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const content = { purpose, boundTo, jti: randomUUID(), iat: now, exp: now + 300, data }
  return new CompactEncrypt(Buffer.from(JSON.stringify(content)))
    .setProtectedHeader({ alg: key.alg, enc: key.enc, kid: key.kid, typ: 'missionapp-pii+jwe' })
    .encrypt(await importJWK(key.jwk, key.alg))
}

/** Move para `secret` os campos sigilosos (ex.: `email`, `pix.key`), como o site faz. */
function splitForm(body: Form, confidentialFields: readonly string[] = []) {
  const [open, secret]: [Form, Form] = [structuredClone(body), {}]
  for (const path of confidentialFields) {
    const parents = path.split('.')
    const name = parents.pop()!
    const source = parents.reduce<unknown>((form, key) => (form as Form | null)?.[key], open)
    if (typeof source !== 'object' || source === null || !(name in source)) continue
    const target = parents.reduce<Form>((form, key) => (form[key] ??= {}) as Form, secret)
    target[name] = (source as Form)[name]
    delete (source as Form)[name]
  }
  return { secret, open }
}

type SignedRoute = NonNullable<ReturnType<typeof routeFor>>

/** A rota que atende este pedido, se ela exige a assinatura do navegador. */
function signedRouteFor(method: string, path: string): SignedRoute | undefined {
  const route = routeFor(method, path)
  return route?.policies[0]?.startsWith('signed') ? route : undefined
}

/** Cifra os campos sigilosos de `body` para a sessão ou o navegador que o pedido informa. */
async function sealBody(
  { envelope }: SignedRoute,
  body: Form,
  sent: (name: string) => string | undefined,
  key?: PublicEnvelopeKeyDescriptor
): Promise<Form> {
  if (!envelope || 'encryptedEnvelope' in body) return body
  const { secret, open } = splitForm(body, envelope.confidentialFields)
  const encryptedEnvelope = await sealForm(
    key ?? (await getSecurityEnvelopeService().publicKeyDescriptor()),
    {
      purpose: envelope.purpose,
      boundTo: sent(envelope.boundTo === 'session' ? SESSION_CONTEXT_HEADER : BROWSER_KEY_HEADER),
      data: secret,
    }
  )
  return { ...open, encryptedEnvelope }
}

/**
 * O pedido que o site enviaria pela sessão `issued`, para quem não usa o cliente de testes:
 * assinado e com os dados sigilosos cifrados, se a rota exige.
 */
export async function sessionRequest(
  { accessToken, session }: IssuedSession,
  { method, path, body }: { method: string; path: string; body?: object },
  binding: string,
  key: PublicEnvelopeKeyDescriptor
) {
  const route = signedRouteFor(method, path)
  const headers: Record<string, string> = {
    ...(route ? signedHeaders(binding) : {}),
    [SESSION_CONTEXT_HEADER]: session.contextId,
    authorization: `Bearer ${accessToken}`,
  }
  if (!route || !body) return { headers, body }
  return { headers, body: await sealBody(route, body as Form, (name) => headers[name], key) }
}

/** Assina e cifra o pedido, se a rota exige; um header já informado pelo teste prevalece. */
async function signAsBrowser(request: ApiRequest, binding: string): Promise<void> {
  const { method, url } = request.request as unknown as { method: string; url: string }
  const route = signedRouteFor(method, new URL(url).pathname)
  if (!route) return

  // Quem informa estes headers está testando o que acontece com os dados abertos
  const writesOwnForm =
    sentHeader(request, 'x-client-type') === 'web' ||
    sentHeader(request, BFF_SECRET_HEADER) !== undefined
  for (const [name, value] of Object.entries(signedHeaders(binding))) {
    if (sentHeader(request, name) === undefined) request.header(name, value)
  }
  const superagent = request.request as unknown as { _data?: Form }
  if (writesOwnForm || !superagent._data) return
  superagent._data = await sealBody(route, superagent._data, (name) => sentHeader(request, name))
}

/**
 * Faz o cliente de testes agir como o servidor do site: todo pedido leva o vínculo do
 * navegador e, com um access token, o contexto da sessão dele. Nas rotas assinadas, leva
 * também a chave do navegador e os dados sigilosos cifrados. O que o teste já informou
 * prevalece.
 */
export async function actAsSite(request: ApiRequest): Promise<void> {
  if (!sentHeader(request, BROWSER_BINDING_HEADER)) {
    request.header(BROWSER_BINDING_HEADER, DEFAULT_BINDING)
  }
  const contextId = await contextOf(sentHeader(request, 'Authorization'))
  if (contextId && !sentHeader(request, SESSION_CONTEXT_HEADER)) {
    request.header(SESSION_CONTEXT_HEADER, contextId)
  }
  await signAsBrowser(request, sentHeader(request, BROWSER_BINDING_HEADER)!)
}

/** Chave do navegador que faz todos os pedidos de teste que não informam outro. */
export const DEFAULT_BROWSER_KEY = browserKeyFor(DEFAULT_BINDING)

/** O que o servidor do site acrescenta depois de conferir a assinatura do navegador. */
const signedHeaders = (binding = DEFAULT_BINDING): Record<string, string> => ({
  [BFF_SECRET_HEADER]: String(env.get('BFF_SHARED_SECRET')),
  [BROWSER_BINDING_HEADER]: binding,
  [BROWSER_KEY_HEADER]: browserKeyFor(binding),
})

/** O login que o site enviaria por um navegador, para quem não usa o cliente de testes. */
export async function signedLogin(
  key: PublicEnvelopeKeyDescriptor,
  credentials: { login: string; password: string },
  binding = newBrowserBinding()
) {
  const headers = signedHeaders(binding)
  const encryptedEnvelope = await sealForm(key, {
    purpose: 'auth.login',
    boundTo: headers[BROWSER_KEY_HEADER],
    data: credentials,
  })
  return { headers, body: { encryptedEnvelope } }
}

/** Headers das rotas exclusivas do site, para a sessão `issued`. */
export function siteHeaders(
  { session }: { session: Pick<IssuedSession['session'], 'contextId'> },
  binding = DEFAULT_BINDING
): Record<string, string> {
  return { ...signedHeaders(binding), [SESSION_CONTEXT_HEADER]: session.contextId }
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

/**
 * Leva a sessão `issued` para o passado, no escritor do servidor, até o access dela poder
 * ser renovado: sem isso, cada renovação de teste esperaria 90 minutos. A última troca
 * também envelhece, então o segredo anterior deixa de poder ser entregue de novo.
 */
export async function expireAccess({ session }: IssuedSession): Promise<void> {
  await ageSession(session, ACCESS_TTL_SECONDS * 1000)
}
