import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import type User from '#models/user'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { settleAll } from '#utils/settle_all'
import db from '@adonisjs/lucid/services/db'

type ChangePasswordPayload = {
  currentPassword: string
  newPassword: string
}

/** Troca de senha autenticada (RF 15.4): confirma a atual e encerra todas as sessões. */
export class ChangePasswordService {
  /**
   * @param user Usuário autenticado.
   * @param payload Senha atual e nova, em texto plano.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns Nada.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual incorreta (campo `currentPassword`).
   * @throws {AuthBusyException} Fila de senhas cheia; nada mudou.
   * @example
   * await new ChangePasswordService().execute(user, { currentPassword, newPassword }, signal)
   */
  async execute(user: User, payload: ChangePasswordPayload, signal?: AbortSignal): Promise<void> {
    await new CurrentPasswordService().confirm(user, payload.currentPassword, signal)
    const prepared = await new PasswordHasherService().prepare(
      'sensitive',
      payload.newPassword,
      signal
    )

    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      user.passwordHash = prepared.asColumn()
      await user.save()
      await new SecurityNotificationsService().record(
        SecurityNotificationType.PASSWORD_CHANGED,
        { userId: user.id, data: { fullName: user.fullName, email: user.email } },
        trx
      )
    })

    await settleAll([
      new AuthRevocationService().revokeAllSessions(user.id, new RefreshTokenService()),
      new LoginAttemptService().recordSuccess(user),
    ])
  }
}
