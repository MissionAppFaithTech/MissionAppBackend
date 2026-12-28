import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import type User from '#models/user'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { IdentityChangeService } from '#services/auth/identity_change_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import type { IdentityChangeContext } from '#types/services/auth/identity_change'

type ChangePasswordPayload = {
  currentPassword: string
  newPassword: string
}

/** Troca de senha autenticada (RF 15.4): confirma a atual e encerra todas as sessões. */
export class ChangePasswordService {
  /**
   * @param actor Usuário autenticado.
   * @param payload Senha atual e nova, em texto plano.
   * @param context IP de origem e cancelamento.
   * @returns Nada.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual incorreta (campo `currentPassword`).
   * @throws {PasswordConfirmationLimitException} Confirmações demais na conta.
   * @throws {AuthBusyException} Fila de senhas cheia; nada mudou.
   * @example
   * await new ChangePasswordService().execute(user, { currentPassword, newPassword }, context)
   */
  async execute(
    actor: User,
    payload: ChangePasswordPayload,
    context: IdentityChangeContext
  ): Promise<void> {
    const proof = await new CurrentPasswordService().confirm(
      actor,
      payload.currentPassword,
      context.signal
    )
    const prepared = await new PasswordHasherService().prepare(
      'sensitive',
      payload.newPassword,
      context.signal
    )

    const identity = new IdentityChangeService()
    await authorizedTransaction(
      actor,
      async (trx) => {
        const user = await identity.lock(actor.id, trx)
        CurrentPasswordService.assertCurrent(proof, user)

        user.passwordHash = prepared.asColumn()
        user.loginAttempts = 0
        await identity.audit(SystemAction.PASSWORD_CHANGED, user, context.ipAddress, trx)
        await new SecurityNotificationsService().record(
          SecurityNotificationType.PASSWORD_CHANGED,
          { userId: user.id, data: { fullName: user.fullName, email: user.email } },
          trx
        )
        await identity.endAccess(user, trx)
      },
      { changesAccount: true }
    )
  }
}
