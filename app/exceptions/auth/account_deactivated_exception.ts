import { Exception } from '@adonisjs/core/exceptions'

/**
 * Conta encerrada pelo titular e mantida desativada (exclusão lógica): o login
 * com a senha certa é recusado até um administrador reativá-la.
 */
export default class AccountDeactivatedException extends Exception {
  static status = 403
  static code = 'E_ACCOUNT_DEACTIVATED'
}
