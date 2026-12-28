import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando o pedido de renovação chegou a sair para o escritor, mas a
 * resposta não voltou (ADR-0049): o segredo pode já ter sido trocado. O cliente
 * nunca o reenvia, porque um segundo uso encerraria todas as sessões da conta.
 */
export default class RefreshUncertainException extends Exception {
  static status = 503
  static code = 'E_REFRESH_UNCERTAIN'

  constructor(message = 'Não foi possível confirmar a renovação da sessão.') {
    super(message)
  }
}
