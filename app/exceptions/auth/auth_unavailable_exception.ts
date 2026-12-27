import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando falta um controle obrigatório de autenticação (hoje, o
 * limitador no Dragonfly) e a operação não pode seguir sem ele (ADR-0047). Não
 * diz nada sobre a senha nem sobre a sessão: o cliente mantém os cookies e
 * tenta de novo depois da espera.
 */
export default class AuthUnavailableException extends Exception {
  static status = 503
  static code = 'E_AUTH_UNAVAILABLE'

  readonly retryAfterSeconds = 5

  constructor(message = 'Serviço temporariamente indisponível. Tente novamente em instantes.') {
    super(message)
  }
}
