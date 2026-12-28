import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import type { SystemAction } from '#enums/user_action_audit/system_action_type'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { sessionEngine } from '#services/auth/session/session_engine'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** O que toda mudança de identidade da conta faz na própria transação (ADR-0048). */
export class IdentityChangeService {
  /**
   * @param userId Conta que vai mudar.
   * @param trx Transação da mudança.
   * @returns A conta com a linha travada: decida por ela, não pela da autenticação.
   * @example
   * const user = await new IdentityChangeService().lock(actor.id, trx)
   */
  async lock(userId: string, trx: TransactionClientContract): Promise<User> {
    return User.query({ client: trx })
      .where('id', userId)
      .whereNull('deletedAt')
      .forUpdate()
      .firstOrFail()
  }

  /**
   * Registra quem mudou a própria conta. Nunca grava senha nem e-mail.
   *
   * @param action Ação auditada.
   * @param user Conta alterada, autora da mudança.
   * @param ipAddress IP de origem.
   * @param trx Transação da mudança.
   * @returns Nada.
   * @example
   * await identity.audit(SystemAction.PASSWORD_CHANGED, user, ipAddress, trx)
   */
  async audit(
    action: SystemAction,
    user: User,
    ipAddress: string | null,
    trx: TransactionClientContract
  ): Promise<void> {
    await UserActionAudit.create(
      { actionType: action, actorId: user.id, targetId: user.id, ipAddress },
      { client: trx }
    )
  }

  /**
   * Encerra tudo que dava acesso à conta: logins em andamento, link de redefinição
   * e sessões. Chame por último: as chaves removidas do escritor não voltam se a
   * transação for desfeita.
   *
   * @param user Conta travada por `trx`, com as mudanças já atribuídas.
   * @param trx Transação da mudança.
   * @returns Nada; grava também as mudanças pendentes em `user`.
   * @example
   * await identity.endAccess(user, trx)
   */
  async endAccess(user: User, trx: TransactionClientContract): Promise<void> {
    user.recoveryPasswordToken = null
    user.recoveryPasswordTokenExpiresAt = null
    await user.save()

    await new LoginAttemptService().cancelPending(user.id, trx)
    await new SecurityNotificationsService().cancelPending(
      user.id,
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      trx
    )
    const { sessions } = await sessionEngine()
    await sessions.end(user.id, { reason: SessionRevocationReason.IDENTITY_CHANGED }, trx)
  }
}
