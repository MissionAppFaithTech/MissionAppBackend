import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Expõe a chave pública RSA-OAEP-256 ativa do backend (e seu fingerprint SPKI
 * SHA-256 para pinning anti-MITM) para que o browser sele campos PII
 * confidenciais antes de enviá-los através do BFF (ADR-0046).
 */
export default class EnvelopeKeysController {
  async show({ response, serialize }: HttpContext) {
    const envelopeKey = await getSecurityEnvelopeService().publicKeyDescriptor()
    response.header('Cache-Control', 'public, max-age=300')

    return serialize({ envelopeKey })
  }
}
