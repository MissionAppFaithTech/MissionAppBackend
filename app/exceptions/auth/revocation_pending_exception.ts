import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando há um incidente de segurança na conta ainda sem confirmação no banco
 * (ADR-0049). Nada é emitido até a conciliação terminar.
 */
export default class RevocationPendingException extends Exception {
  static status = 503
  static code = 'E_REVOCATION_PENDING'

  readonly retryAfterSeconds = 15

  constructor(message = 'Estamos restabelecendo o acesso. Tente novamente em instantes.') {
    super(message)
  }
}
