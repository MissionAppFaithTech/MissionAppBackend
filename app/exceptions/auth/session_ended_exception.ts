import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando a sessão acabou de vez: vencida, encerrada ou de outro navegador
 * (ADR-0049). Não diz qual dos motivos, e renovar não adianta: é preciso entrar de novo.
 */
export default class SessionEndedException extends Exception {
  static status = 401
  static code = 'E_SESSION_ENDED'

  constructor(message = 'Sua sessão terminou. Entre novamente para continuar.') {
    super(message)
  }
}
