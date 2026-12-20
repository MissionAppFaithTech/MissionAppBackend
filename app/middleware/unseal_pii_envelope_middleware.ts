import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export type UnsealPiiEnvelopeOptions = {
  purpose: string
}

/**
 * Abre `encryptedEnvelope` (JWE `RSA-OAEP-256` + `A256GCM`) enviado pelo
 * browser através do BFF e mescla os campos decifrados no corpo da requisição
 * antes da validação do VineJS (ADR-0045).
 */
export default class UnsealPiiEnvelopeMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: UnsealPiiEnvelopeOptions) {
    const body = ctx.request.body() as Record<string, unknown>
    const envelope = body?.encryptedEnvelope

    if (envelope !== undefined) {
      const decrypted = await getSecurityEnvelopeService().unseal<Record<string, unknown>>(
        typeof envelope === 'string' ? envelope : '',
        options.purpose
      )
      const merged: Record<string, unknown> = { ...body, ...decrypted }
      delete merged.encryptedEnvelope
      ctx.request.updateBody(merged)
    }

    return next()
  }
}
