import { Exception } from '@adonisjs/core/exceptions'

/**
 * Envelope JWE ponta-a-ponta malformado, expirado, com `purpose` incompatível
 * ou selado com chave desconhecida (ADR-0045).
 */
export default class InvalidEncryptedEnvelopeException extends Exception {
  static status = 422
  static code = 'E_INVALID_ENCRYPTED_ENVELOPE'

  constructor(message = 'Envelope criptografado inválido ou expirado.') {
    super(message, {
      status: InvalidEncryptedEnvelopeException.status,
      code: InvalidEncryptedEnvelopeException.code,
    })
  }
}
