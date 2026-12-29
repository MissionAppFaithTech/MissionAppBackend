import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando uma renovação aconteceu, a resposta se perdeu e já passou o prazo para
 * entregá-la de novo (ADR-0050). Só esta sessão acabou; as outras da conta continuam.
 */
export default class RefreshRecoveryExpiredException extends Exception {
  static status = 409
  static code = 'E_REFRESH_RECOVERY_EXPIRED'

  constructor(message = 'Sua sessão terminou neste navegador. Entre novamente para continuar.') {
    super(message)
  }
}
