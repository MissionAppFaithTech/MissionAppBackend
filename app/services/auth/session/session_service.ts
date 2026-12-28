import { SESSION_ABSOLUTE_SECONDS, WEB_CHANNEL } from '#constants/auth_session'
import type { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import RefreshReusedException from '#exceptions/auth/refresh_reused_exception'
import RefreshUncertainException from '#exceptions/auth/refresh_uncertain_exception'
import RevocationPendingException from '#exceptions/auth/revocation_pending_exception'
import SessionEndedException from '#exceptions/auth/session_ended_exception'
import AuthSession from '#models/auth_session'
import type User from '#models/user'
import type { AccessTokenService } from '#services/auth/session/access_token_service'
import type { RefreshIncidentService } from '#services/auth/session/refresh_incident_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import type {
  AccessTokenSubject,
  IssuedSession,
  RefreshInput,
  RotationOutcome,
} from '#types/services/auth/session'
import { newRefreshSecret, refreshDigest } from '#utils/session_secret'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { v7 as uuidv7 } from 'uuid'

type SessionEngine = {
  writer: RefreshWriter
  tokens: AccessTokenService
  incidents: RefreshIncidentService
  writerEpoch: string
}

/**
 * Vida de uma sessão (ADR-0049): abrir no login, renovar e encerrar. O PostgreSQL
 * diz se ela foi encerrada; o escritor diz qual segredo ainda a renova.
 */
export class SessionService {
  readonly #engine: SessionEngine

  /** @param engine Escritor, assinatura, incidentes e a época atual do escritor. */
  constructor(engine: SessionEngine) {
    this.#engine = engine
  }

  /**
   * Abre a sessão de uma entrada na transação que a conclui. Entregue o resultado só
   * depois do commit: se ele falhar, a chave criada no escritor não serve para nada.
   *
   * @param user Conta apta a entrar, com a linha travada por `trx`.
   * @param binding Vínculo com o navegador (`browserBinding`).
   * @param trx Transação do login ou do cadastro.
   * @returns Tokens e prazos da sessão nova.
   * @throws {RevocationPendingException} A conta tem um incidente ainda não concluído.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * const issued = await sessions.open(user, binding, trx)
   */
  async open(user: User, binding: Buffer, trx: TransactionClientContract): Promise<IssuedSession> {
    const { writer, writerEpoch } = this.#engine
    const [familyId, contextId, refreshToken] = [uuidv7(), randomUUID(), newRefreshSecret()]

    // NOTE: o segundo do login é lido uma vez só, no banco; escritor e site o copiam
    const inserted = await trx.rawQuery<{ rows: [{ login_at: string }] }>(
      `INSERT INTO auth_sessions
         (id, user_id, context_id, channel, proof_hash, writer_epoch, started_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, login.at, login.at + make_interval(secs => ?)
       FROM (SELECT date_trunc('second', clock_timestamp()) AS at) AS login
       RETURNING extract(epoch FROM started_at)::bigint AS login_at`,
      [familyId, user.id, contextId, WEB_CHANNEL, binding, writerEpoch, SESSION_ABSOLUTE_SECONDS]
    )
    const loginAt = Number(inserted.rows[0].login_at)

    const created = await writer.create({
      userId: user.id,
      familyId,
      contextId,
      role: user.role,
      secretDigest: refreshDigest(refreshToken)!,
      binding,
      loginAt,
    })
    if (created.kind === 'held') throw new RevocationPendingException()
    trx.after('rollback', () => this.#discard(user.id, familyId))

    const { idleExpiresAt, absoluteExpiresAt } = created
    return this.#issue(
      {
        userId: user.id,
        role: user.role,
        familyId,
        contextId,
        binding,
        loginAt,
        idleExpiresAt,
        absoluteExpiresAt,
      },
      { refreshToken, generation: 0, issuedAt: loginAt }
    )
  }

  /**
   * Renova a sessão sem consultar o banco. Um segredo já usado encerra todas as
   * sessões da conta antes de a recusa sair.
   *
   * @param input Pedido já autenticado como vindo do site.
   * @returns O par novo; o segredo recebido deixou de valer.
   * @throws {SessionEndedException} Sessão vencida, encerrada ou de outro navegador.
   * @throws {RefreshReusedException} Segredo já usado, com a revogação confirmada.
   * @throws {RevocationPendingException} Incidente ainda sem confirmação no banco.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} Não se sabe se a troca aconteceu.
   * @example
   * const issued = await sessions.refresh({ userId, familyId, contextId, ... })
   */
  async refresh(input: RefreshInput): Promise<IssuedSession> {
    const { userId, familyId, contextId, binding, generation } = input
    const secretDigest = refreshDigest(input.refreshToken)
    if (!secretDigest || input.writerEpoch !== this.#engine.writerEpoch) {
      throw new SessionEndedException()
    }

    const refreshToken = newRefreshSecret()
    const outcome = await this.#engine.writer.rotate({
      userId,
      familyId,
      contextId,
      binding,
      generation,
      secretDigest,
      nextSecretDigest: refreshDigest(refreshToken)!,
    })

    if (outcome.kind !== 'rotated') return this.#refuse(outcome, userId)

    const { role, loginAt, idleExpiresAt, absoluteExpiresAt } = outcome
    return this.#issueRotated(
      { userId, role, familyId, contextId, binding, loginAt, idleExpiresAt, absoluteExpiresAt },
      { refreshToken, generation: outcome.generation, issuedAt: outcome.rotatedAt }
    )
  }

  /**
   * Encerra sessões na transação da mudança que as derruba. As chaves saem do
   * escritor antes do commit: se ele não confirma, a mudança inteira é desfeita.
   *
   * @param userId Titular, com a linha travada por `trx`.
   * @param options.reason Motivo gravado em cada sessão.
   * @param options.familyId Só esta sessão; ausente, todas.
   * @param trx Transação da mudança.
   * @returns Quantas sessões foram encerradas agora.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * await sessions.end(user.id, { reason: SessionRevocationReason.LOGOUT_ALL }, trx)
   */
  async end(
    userId: string,
    { reason, familyId }: { reason: SessionRevocationReason; familyId?: string },
    trx: TransactionClientContract
  ): Promise<number> {
    const open = await AuthSession.query({ client: trx })
      .where('userId', userId)
      .whereNull('revokedAt')
      .if(familyId, (query) => query.where('id', familyId!))
      .orderBy('id')
      .forUpdate()
    if (open.length === 0) return 0

    const ids = open.map((session) => session.id)
    await AuthSession.query({ client: trx })
      .whereIn('id', ids)
      .update({ revokedAt: DateTime.now().toSQL(), revocationReason: reason })

    // NOTE: as de outra época já não podem renovar: o escritor delas não existe mais
    const renewable = open.filter((session) => session.writerEpoch === this.#engine.writerEpoch)
    await this.#engine.writer.remove(
      userId,
      renewable.map((session) => session.id)
    )
    return ids.length
  }

  async #refuse(
    outcome: Exclude<RotationOutcome, { kind: 'rotated' }>,
    userId: string
  ): Promise<never> {
    if (outcome.kind === 'held') throw new RevocationPendingException()
    if (outcome.kind === 'ended') throw new SessionEndedException()
    await this.#engine.incidents.revokeAll({ ...outcome, userId })
    throw outcome.reason === 'REUSED' ? new RefreshReusedException() : new SessionEndedException()
  }

  /** Depois da troca, qualquer falha é incerta: o segredo antigo já não vale. */
  async #issueRotated(
    subject: AccessTokenSubject,
    renewed: { refreshToken: string; generation: number; issuedAt: number }
  ): Promise<IssuedSession> {
    try {
      return await this.#issue(subject, renewed)
    } catch (error) {
      logger.error(
        { err: error, event: 'refresh_issue_failed' },
        'could not sign a rotated session'
      )
      throw new RefreshUncertainException()
    }
  }

  async #issue(
    subject: AccessTokenSubject,
    {
      refreshToken,
      generation,
      issuedAt,
    }: { refreshToken: string; generation: number; issuedAt: number }
  ): Promise<IssuedSession> {
    const { accessToken, accessExpiresAt } = await this.#engine.tokens.issue(subject, issuedAt)
    return {
      accessToken,
      refreshToken,
      session: {
        writerEpoch: this.#engine.writerEpoch,
        sub: subject.userId,
        fid: subject.familyId,
        contextId: subject.contextId,
        role: subject.role,
        generation,
        loginAt: subject.loginAt,
        accessExpiresAt,
        idleExpiresAt: subject.idleExpiresAt,
        absoluteExpiresAt: subject.absoluteExpiresAt,
      },
    }
  }

  /** Ninguém recebeu esta sessão; se a remoção falhar, a chave vence sozinha. */
  async #discard(userId: string, familyId: string): Promise<void> {
    try {
      await this.#engine.writer.remove(userId, [familyId])
    } catch (error) {
      logger.warn({ err: error, event: 'session_discard_failed' }, 'could not discard a session')
    }
  }
}
