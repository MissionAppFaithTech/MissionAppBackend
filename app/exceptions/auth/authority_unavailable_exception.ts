import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando o PostgreSQL não pôde confirmar a sessão (ADR-0049). Sem essa
 * resposta nada privado é lido nem gravado; não significa que a sessão acabou.
 */
export default class AuthorityUnavailableException extends Exception {
  static status = 503
  static code = 'E_AUTHORITY_UNAVAILABLE'

  readonly retryAfterSeconds = 5

  constructor(message = 'Serviço temporariamente indisponível. Tente novamente em instantes.') {
    super(message)
  }
}
