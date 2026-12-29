import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando uma rota que exige a assinatura do navegador recebe um pedido sem ela,
 * ou assinado por outra chave (ADR-0050). Nada foi conferido nem gravado.
 */
export default class UnsignedRequestException extends Exception {
  static status = 403
  static code = 'E_UNSIGNED_REQUEST'

  constructor(message = 'Não foi possível confirmar que o pedido saiu deste navegador.') {
    super(message)
  }
}
