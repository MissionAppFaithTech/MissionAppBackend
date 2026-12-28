import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import type User from '#models/user'
import { IdentityChangeService } from '#services/auth/identity_change_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { sessionEngine } from '#services/auth/session/session_engine'

/** Encerra todas as sessões da conta, inclusive a que fez o pedido (ADR-0049). */
export class EndAllSessionsService {
  /**
   * @param actor Conta autenticada.
   * @param ipAddress IP de origem, gravado na auditoria.
   * @returns Nada; um login em andamento também é cancelado.
   * @throws {AuthUnavailableException} O escritor não confirmou: nada foi encerrado.
   * @example
   * await new EndAllSessionsService().execute(user, ipAddress)
   */
  async execute(actor: User, ipAddress: string | null): Promise<void> {
    const { sessions } = await sessionEngine()
    await authorizedTransaction(
      actor,
      async (trx) => {
        await new LoginAttemptService().cancelPending(actor.id, trx)
        await new IdentityChangeService().audit(
          SystemAction.ALL_SESSIONS_ENDED,
          actor,
          ipAddress,
          trx
        )
        await sessions.end(actor.id, { reason: SessionRevocationReason.LOGOUT_ALL }, trx)
      },
      { changesAccount: true }
    )
  }
}
