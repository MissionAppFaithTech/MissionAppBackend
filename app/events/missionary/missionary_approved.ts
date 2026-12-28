import { BaseEvent } from '@adonisjs/core/events'

/**
 * Disparado depois do commit da aprovação de um missionário. Consumido por
 * `IndexMissionaryListener`, que o inclui na busca. O e-mail não passa por aqui:
 * é gravado na própria transação (ADR-0048).
 */
export default class MissionaryApproved extends BaseEvent {
  constructor(
    /** Id do usuário, a chave do índice de busca. */
    readonly id: string,
    readonly fullName: string
  ) {
    super()
  }
}
