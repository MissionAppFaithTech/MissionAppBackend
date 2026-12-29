import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando o access ainda vale por mais tempo do que a antecedência aceita para
 * renovar (ADR-0050). Nada mudou: basta pedir de novo perto do fim.
 */
export default class RefreshNotDueException extends Exception {
  static status = 409
  static code = 'E_REFRESH_NOT_DUE'

  constructor(message = 'Ainda não é hora de renovar a sessão.') {
    super(message)
  }
}
