import type { AccountClosure } from '#enums/user/account_closure'
import type { UserRole } from '#enums/user/user_role'
import { BaseEvent } from '@adonisjs/core/events'

/**
 * Disparado após o encerramento de conta pelo titular (RF 15.5), depois do
 * commit. Consumido por `RemoveMissionaryFromSearchListener`, que tira o
 * missionário desativado do índice de busca.
 */
export default class AccountClosed extends BaseEvent {
  constructor(
    readonly id: string,
    readonly role: UserRole,
    readonly closure: AccountClosure
  ) {
    super()
  }
}
