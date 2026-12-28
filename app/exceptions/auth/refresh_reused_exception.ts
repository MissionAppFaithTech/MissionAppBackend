import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada depois que o segundo uso de um segredo de renovação encerrou todas as
 * sessões da conta (ADR-0049). Só sai com a revogação já gravada.
 */
export default class RefreshReusedException extends Exception {
  static status = 401
  static code = 'E_REFRESH_REUSED'

  constructor(message = 'Encerramos suas sessões por segurança. Entre novamente para continuar.') {
    super(message)
  }
}
