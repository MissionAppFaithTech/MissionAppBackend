import { BaseEvent } from '@adonisjs/core/events'

/**
 * Disparado após a troca do e-mail de login. Consumido por
 * `SendEmailChangedEmailListener`, que enfileira o aviso de segurança para o
 * endereço anterior — o único que o titular legítimo ainda controla se a
 * troca não foi dele. O novo endereço viaja já mascarado: o payload fica
 * persistido no Redis e o aviso nunca o mostra por inteiro.
 */
export default class EmailChanged extends BaseEvent {
  constructor(
    readonly fullName: string,
    /** Endereço anterior — o destinatário do aviso. */
    readonly email: string,
    readonly maskedNewEmail: string
  ) {
    super()
  }
}
