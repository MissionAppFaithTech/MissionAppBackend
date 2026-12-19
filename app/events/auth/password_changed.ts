import { BaseEvent } from '@adonisjs/core/events'

/**
 * Disparado após a troca de senha autenticada (RF 15.4). Consumido por
 * `SendPasswordChangedEmailListener`, que enfileira o aviso de segurança ao
 * titular via BullMQ.
 */
export default class PasswordChanged extends BaseEvent {
  constructor(
    readonly fullName: string,
    readonly email: string
  ) {
    super()
  }
}
