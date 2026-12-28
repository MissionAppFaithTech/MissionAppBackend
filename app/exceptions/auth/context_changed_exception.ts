import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando a tela que enviou o pedido foi aberta por outra sessão (ADR-0049).
 * Nada é lido nem gravado.
 */
export default class ContextChangedException extends Exception {
  static status = 409
  static code = 'E_CONTEXT_CHANGED'

  constructor(message = 'A conta mudou em outra aba. Reabra a página.') {
    super(message)
  }
}
