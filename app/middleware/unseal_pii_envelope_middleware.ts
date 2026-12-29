import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import { isWebBffRequest } from '#services/shared/crypto/confidential_response_sealer'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import type { RequestContext } from '#types/http/context'
import { BROWSER_KEY_HEADER, SESSION_CONTEXT_HEADER } from '#utils/browser_binding'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export type UnsealPiiEnvelopeOptions = {
  purpose: string
  /**
   * Caminhos (ex.: `email`, `workAddress.zip`, `pix.key`) proibidos em texto
   * claro quando a requisição passa pelo BFF web (`x-client-type: web`).
   */
  confidentialFields?: readonly string[]
  /**
   * Prende o envelope ao pedido (ADR-0050): `browser`, à chave de quem está entrando;
   * `session`, à sessão que o enviou. Um envelope capturado não serve em outro lugar.
   */
  boundTo?: 'browser' | 'session'
}

/** O que o envelope precisa trazer, lido dos headers que o site já conferiu. */
function bindingOf(
  request: RequestContext,
  boundTo: UnsealPiiEnvelopeOptions['boundTo']
): string | undefined {
  if (boundTo === undefined) return undefined
  const name = boundTo === 'browser' ? BROWSER_KEY_HEADER : SESSION_CONTEXT_HEADER
  return request.header(name) ?? ''
}

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Mescla recursivamente objetos simples para permitir payloads híbridos (ex.:
 * `workAddress: { city, state, country }` visível + `workAddress: { zip, district }`
 * dentro do `encryptedEnvelope`) sem perder os campos públicos nem abrir brecha
 * de prototype pollution.
 */
export function deepMergePlainObjects(
  base: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(incoming)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue
    const existing = result[key]
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = deepMergePlainObjects(existing, value)
    } else {
      result[key] = value
    }
  }
  return result
}

function hasPathValue(target: Record<string, unknown>, dotPath: string): boolean {
  const segments = dotPath.split('.')
  let current: unknown = target
  for (const segment of segments) {
    if (!isPlainObject(current) || !(segment in current)) return false
    current = current[segment]
  }
  return current !== undefined
}

function findLeakedPlaintextField(
  body: Record<string, unknown>,
  confidentialFields: readonly string[] | undefined
): string | null {
  if (!confidentialFields?.length) return null
  for (const path of confidentialFields) {
    if (hasPathValue(body, path)) return path
  }
  return null
}

/**
 * Abre `encryptedEnvelope` (JWE `RSA-OAEP-256` + `A256GCM`) enviado pelo
 * browser através do BFF e mescla recursivamente os campos decifrados no corpo
 * da requisição antes da validação do VineJS (ADR-0046).
 *
 * Para tráfego oriundo do BFF web (`x-client-type: web`), opera em modo
 * fail-closed: rejeita com 422 `E_INVALID_ENCRYPTED_ENVELOPE` qualquer campo
 * confidencial enviado em texto claro fora de `encryptedEnvelope`.
 */
export default class UnsealPiiEnvelopeMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: UnsealPiiEnvelopeOptions) {
    const rawBody = ctx.request.body()
    const body: Record<string, unknown> = isPlainObject(rawBody) ? rawBody : {}

    const isWebBff = isWebBffRequest(ctx)
    if (isWebBff) {
      const leaked = findLeakedPlaintextField(body, options.confidentialFields)
      if (leaked) {
        throw new InvalidEncryptedEnvelopeException(
          'Campos confidenciais devem ser enviados exclusivamente dentro de encryptedEnvelope.'
        )
      }
    }

    const envelope = body.encryptedEnvelope
    if (envelope !== undefined) {
      const decrypted = await getSecurityEnvelopeService().unseal<Record<string, unknown>>(
        typeof envelope === 'string' ? envelope : '',
        options.purpose,
        bindingOf(ctx.request, options.boundTo)
      )
      const outerWithoutEnvelope: Record<string, unknown> = { ...body }
      delete outerWithoutEnvelope.encryptedEnvelope
      ctx.request.updateBody(deepMergePlainObjects(outerWithoutEnvelope, decrypted))
    }

    return next()
  }
}
