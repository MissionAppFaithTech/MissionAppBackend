import { Exception } from '@adonisjs/core/exceptions'

/**
 * Lançada quando a fila de cálculo de senhas está cheia ou a espera passou do
 * prazo (ADR-0047), ou quando falta memória para sessões novas (ADR-0050). Nenhuma senha foi conferida: não conta como tentativa
 * errada, e o cliente pode pedir de novo depois da espera.
 */
export default class AuthBusyException extends Exception {
  static status = 503
  static code = 'E_AUTH_BUSY'

  constructor(
    message = 'Estamos recebendo muitos acessos. Tente de novo em instantes.',
    readonly retryAfterSeconds = 1
  ) {
    super(message)
  }
}
