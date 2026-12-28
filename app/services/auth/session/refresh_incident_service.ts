import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import RevocationPendingException from '#exceptions/auth/revocation_pending_exception'
import AuthRevocationEvent from '#models/auth_revocation_event'
import AuthSession from '#models/auth_session'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import type { AccountHold } from '#types/services/auth/session'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'

const PENDING_BATCH_SIZE = 100

type Incident = AccountHold & { reason: AuthRevocationEvent['reason'] }

/**
 * Resposta a um segredo de renovação já usado (ADR-0049). O escritor bloqueia a conta
 * na hora; aqui todas as sessões são encerradas no banco, e só depois a conta é
 * liberada para um novo login. Tudo pode ser repetido sem efeito dobrado, porque uma
 * queda no meio é concluída pela conciliação.
 */
export class RefreshIncidentService {
  readonly #writer: RefreshWriter
  readonly #writerEpoch: string

  /**
   * @param writer Escritor das sessões.
   * @param writerEpoch Época atual do escritor.
   */
  constructor(writer: RefreshWriter, writerEpoch: string) {
    this.#writer = writer
    this.#writerEpoch = writerEpoch
  }

  /**
   * Encerra todas as sessões da conta. Só retorna com a revogação gravada.
   *
   * @param incident Incidente aberto pelo escritor.
   * @throws {RevocationPendingException} Sem confirmação do banco: a conta segue bloqueada.
   * @example
   * await incidents.revokeAll({ incidentId, userId, reason: 'REUSED' })
   */
  async revokeAll(incident: Incident): Promise<void> {
    try {
      await db.transaction((trx) => this.#revokeWithin(incident, trx))
    } catch (error) {
      logger.fatal(
        { err: error, event: 'refresh_incident_unconfirmed', incidentId: incident.incidentId },
        'refresh incident not confirmed in the database'
      )
      throw new RevocationPendingException()
    }

    try {
      await this.#settle(incident)
    } catch (error) {
      // NOTE: as sessões já estão encerradas; falta só liberar a conta, e a conciliação faz
      logger.warn({ err: error, event: 'refresh_incident_unsettled' }, 'incident cleanup deferred')
    }
  }

  /**
   * Conclui o que uma queda deixou pela metade: bloqueios sem revogação gravada e
   * revogações sem limpeza. Não usa filas, para funcionar mesmo com elas paradas.
   *
   * @returns Quantos incidentes foram concluídos; os que falharem ficam para a próxima vez.
   * @example
   * const settled = await incidents.reconcile()
   */
  async reconcile(): Promise<number> {
    let settled = 0
    for (const hold of await this.#writer.holds()) {
      settled += await this.#attempt(hold, async () => {
        const incident: Incident = { ...hold, reason: 'RECOVERED' }
        await db.transaction((trx) => this.#revokeWithin(incident, trx))
        await this.#settle(hold)
      })
    }

    const pending = await AuthRevocationEvent.query()
      .whereNull('cleanupAt')
      .orderBy('createdAt')
      .limit(PENDING_BATCH_SIZE)
    for (const { incidentId, userId } of pending) {
      const hold = { incidentId, userId }
      settled += await this.#attempt(hold, () => this.#settle(hold))
    }
    return settled
  }

  /** Um incidente com problema não impede os outros de serem concluídos. */
  async #attempt({ incidentId }: AccountHold, conclude: () => Promise<void>): Promise<0 | 1> {
    try {
      await conclude()
      return 1
    } catch (error) {
      logger.error(
        { err: error, event: 'refresh_incident_reconcile_failed', incidentId },
        'refresh incident not reconciled'
      )
      return 0
    }
  }

  async #revokeWithin(
    { incidentId, userId, reason }: Incident,
    trx: TransactionClientContract
  ): Promise<void> {
    const user = await User.query({ client: trx }).where('id', userId).forUpdate().first()
    // NOTE: conta excluída: as sessões saíram junto com ela
    if (!user) return

    const known = await AuthRevocationEvent.query({ client: trx })
      .where('incidentId', incidentId)
      .first()
    if (known) {
      if (known.userId !== userId) throw new Error('incidente registrado para outra conta')
      return
    }

    const event = await AuthRevocationEvent.create(
      { incidentId, userId, reason, writerEpoch: this.#writerEpoch },
      { client: trx }
    )
    await new LoginAttemptService().cancelPending(userId, trx)
    await this.#cancelPasswordReset(user, trx)
    await this.#revokeSessions(event, trx)
    await UserActionAudit.create(
      { actionType: SystemAction.SESSION_INCIDENT, targetId: userId, metadata: { reason } },
      { client: trx }
    )
  }

  async #cancelPasswordReset(user: User, trx: TransactionClientContract): Promise<void> {
    user.recoveryPasswordToken = null
    user.recoveryPasswordTokenExpiresAt = null
    await user.save()
    await new SecurityNotificationsService().cancelPending(
      user.id,
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      trx
    )
  }

  async #revokeSessions(event: AuthRevocationEvent, trx: TransactionClientContract): Promise<void> {
    const open = await AuthSession.query({ client: trx })
      .where('userId', event.userId)
      .whereNull('revokedAt')
      .orderBy('id')
      .forUpdate()
    await AuthSession.query({ client: trx })
      .whereIn(
        'id',
        open.map((session) => session.id)
      )
      .update({
        revokedAt: DateTime.now().toSQL(),
        revocationReason: SessionRevocationReason.REFRESH_INCIDENT,
        revocationEventId: event.id,
      })
  }

  /** Tira do escritor as sessões que o incidente encerrou e libera a conta, nesta ordem. */
  async #settle(hold: AccountHold): Promise<void> {
    const event = await AuthRevocationEvent.findBy('incidentId', hold.incidentId)
    if (event) {
      const sessions = await AuthSession.query()
        .where('revocationEventId', event.id)
        .where('writerEpoch', this.#writerEpoch)
      await this.#writer.remove(
        hold.userId,
        sessions.map((session) => session.id)
      )
    }
    await this.#writer.releaseHold(hold)
    if (event && !event.cleanupAt) await event.merge({ cleanupAt: DateTime.now() }).save()
  }
}
