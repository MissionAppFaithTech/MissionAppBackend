import { Exception } from '@adonisjs/core/exceptions'

/** Rota interna chamada por quem não é o servidor do site (ADR-0047). */
export default class BffOnlyException extends Exception {
  static status = 403
  static code = 'E_BFF_ONLY'

  constructor(message = 'Esta operação só está disponível para o site do MissionApp.') {
    super(message)
  }
}
