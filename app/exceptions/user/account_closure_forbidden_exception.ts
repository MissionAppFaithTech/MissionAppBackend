import { Exception } from '@adonisjs/core/exceptions'

/** Só missionários e apoiadores encerram a própria conta (RF 15.5). */
export default class AccountClosureForbiddenException extends Exception {
  static status = 403
  static code = 'E_ACCOUNT_CLOSURE_FORBIDDEN'
}
