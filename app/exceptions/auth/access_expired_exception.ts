import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando o access token íntegro passou dos 90 minutos (ADR-0049). A sessão
 * pode continuar aberta: o site a renova e envia o pedido de novo.
 */
export default class AccessExpiredException extends Exception {
  static status = 401
  static code = 'E_ACCESS_EXPIRED'

  constructor(message = 'Seu acesso expirou. Renove a sessão para continuar.') {
    super(message)
  }
}
