import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando uma entrada, renovação ou saída chega sem o vínculo do navegador
 * (ADR-0049). Só o servidor do site chama essas rotas.
 */
export default class MissingBrowserBindingException extends Exception {
  static status = 400
  static code = 'E_MISSING_BROWSER_BINDING'

  constructor(message = 'Pedido sem a identificação do navegador.') {
    super(message)
  }
}
