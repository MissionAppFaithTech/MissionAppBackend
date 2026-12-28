import { SecurityEnvelopeUsSchema } from '#database/schema'

/**
 * Formulário cifrado já recebido (ADR-0046 e ADR-0048). A gravação passa pelo
 * `EnvelopeUseStore`, que decide se é o primeiro uso.
 */
export default class SecurityEnvelopeUse extends SecurityEnvelopeUsSchema {
  static table = 'security_envelope_uses'
  static selfAssignPrimaryKey = true
}
