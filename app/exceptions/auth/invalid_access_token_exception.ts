import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando o access token não é desta API, foi alterado ou pertence a outro
 * navegador (ADR-0049). Renovar não adianta: é preciso entrar de novo.
 */
export default class InvalidAccessTokenException extends Exception {
  static status = 401
  static code = 'E_INVALID_TOKEN'

  constructor(message = 'Sua sessão não é válida. Entre novamente para continuar.') {
    super(message)
  }
}
