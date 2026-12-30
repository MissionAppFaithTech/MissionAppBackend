import { SESSION_ABSOLUTE_SECONDS, WEB_CHANNEL } from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import RefreshNotDueException from '#exceptions/auth/refresh_not_due_exception'
import RefreshRecoveryExpiredException from '#exceptions/auth/refresh_recovery_expired_exception'
import RefreshReusedException from '#exceptions/auth/refresh_reused_exception'
import RefreshUncertainException from '#exceptions/auth/refresh_uncertain_exception'
import RevocationPendingException from '#exceptions/auth/revocation_pending_exception'
import SessionEndedException from '#exceptions/auth/session_ended_exception'
import AuthSession from '#models/auth_session'
import User from '#models/user'
import type { AccessTokenService } from '#services/auth/session/access_token_service'
import type { RefreshCapsuleService } from '#services/auth/session/refresh_capsule_service'
import type { RefreshIncidentService } from '#services/auth/session/refresh_incident_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import { serviceCounters } from '#services/shared/service_counters'
import type {
  AccessTokenIdentity,
  AccessTokenSubject,
  BrowserProof,
  CapsuleLinks,
  IssuedSession,
  PresentedSecret,
  RefreshInput,
  RenewalOutcome,
  SecretStatus,
} from '#types/services/auth/session'
import { settleAll } from '#utils/settle_all'
import { newRefreshSecret, refreshDigest } from '#utils/session_secret'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { v7 as uuidv7 } from 'uuid'

type SessionEngine = {
  writer: RefreshWriter
  tokens: AccessTokenService
  incidents: RefreshIncidentService
  capsules: RefreshCapsuleService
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
   * @param browser O navegador que entra; a sessão só renova a partir dele.
   * @param trx Transação do login ou do cadastro.
   * @returns Tokens e prazos da sessão nova.
   * @throws {RevocationPendingException} A conta tem um incidente ainda não concluído.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * const issued = await sessions.open(user, { binding, browserKey }, trx)
   */
  async open(
    user: User,
    browser: BrowserProof,
    trx: TransactionClientContract
  ): Promise<IssuedSession> {
    const { writer, writerEpoch } = this.#engine
    const [familyId, contextId, refreshToken] = [uuidv7(), randomUUID(), newRefreshSecret()]

    // NOTE: o segundo do login é lido uma vez só, no banco; escritor e site o copiam
    const inserted = await trx.rawQuery<{ rows: [{ login_at: string }] }>(
      `INSERT INTO auth_sessions
         (id, user_id, context_id, channel, proof_hash, browser_jkt, writer_epoch, started_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, login.at, login.at + make_interval(secs => ?)
       FROM (SELECT date_trunc('second', clock_timestamp()) AS at) AS login
       RETURNING extract(epoch FROM started_at)::bigint AS login_at`,
      [
        familyId,
        user.id,
        contextId,
        WEB_CHANNEL,
        browser.binding,
        browser.browserKey,
        writerEpoch,
        SESSION_ABSOLUTE_SECONDS,
      ]
    )
    const loginAt = Number(inserted.rows[0].login_at)

    const created = await writer.create({
      userId: user.id,
      familyId,
      contextId,
      role: user.role,
      secretDigest: refreshDigest(refreshToken)!,
      ...browser,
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
        ...browser,
        loginAt,
        idleExpiresAt,
        absoluteExpiresAt,
      },
      { refreshToken, generation: 0, issuedAt: loginAt }
    )
  }

  /**
   * Renova a sessão sem consultar o banco. Se a mesma renovação já aconteceu há menos de
   * 30 s, devolve os mesmos tokens dela. Um segredo antigo encerra todas as sessões da
   * conta antes de a recusa sair.
   *
   * @param input Pedido já autenticado como vindo do site, assinado pelo navegador.
   * @returns O par que vale agora; o segredo recebido deixou de valer.
   * @throws {SessionEndedException} Sessão vencida, encerrada ou de outro navegador.
   * @throws {RefreshReusedException} Segredo já usado, com a revogação confirmada.
   * @throws {RefreshNotDueException} Ainda é cedo: nada mudou.
   * @throws {RevocationPendingException} Incidente ainda sem confirmação no banco.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} Não se sabe se a troca aconteceu.
   * @example
   * const issued = await sessions.refresh({ userId, familyId, contextId, ... })
   */
  refresh(input: RefreshInput): Promise<IssuedSession> {
    return this.#renew('rotate', input)
  }

  /**
   * Repete uma renovação cuja resposta se perdeu. Vir tarde encerra só esta sessão: não é
   * sinal de roubo.
   *
   * @param input O mesmo pedido, assinado de novo.
   * @returns O par que vale agora.
   * @throws {RefreshRecoveryExpiredException} A renovação aconteceu há mais de 30 s.
   * @throws {SessionEndedException} Sessão vencida, encerrada ou de outro navegador.
   * @throws {RefreshNotDueException} Ainda é cedo: nada mudou.
   * @throws {RevocationPendingException} Incidente ainda sem confirmação no banco.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} Não se sabe se a troca aconteceu.
   * @example
   * const issued = await sessions.resume(input)
   */
  resume(input: RefreshInput): Promise<IssuedSession> {
    return this.#renew('resume', input)
  }

  /**
   * Diz em que estado está o segredo do site, sem mudar nada.
   *
   * @param input Segredo e navegador.
   * @returns Se ele vale, se a troca dele ainda pode ser entregue ou se já é antigo.
   * @throws {SessionEndedException} Sessão vencida, encerrada ou de outro navegador.
   * @throws {RevocationPendingException} Conta com um incidente em andamento.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * const { state } = await sessions.check(input)
   */
  async check(input: RefreshInput): Promise<{ state: Exclude<SecretStatus, 'held' | 'ended'> }> {
    const state = await this.#engine.writer.check(this.#presented(input))
    if (state === 'held') throw new RevocationPendingException()
    if (state === 'ended') throw new SessionEndedException()
    return { state }
  }

  /**
   * Confere se esta réplica tem as mesmas chaves de recuperação que as outras. Uma chave
   * diferente recusaria as renovações perdidas das outras réplicas.
   *
   * @returns `false` se alguma chave é outra; `true` também sem o escritor, que é outra falha.
   * @example
   * const agrees = await sessions.sharesRecoveryKeys()
   */
  async sharesRecoveryKeys(): Promise<boolean> {
    const { writer, capsules } = this.#engine
    try {
      const answers = await settleAll(
        capsules.kids.map(async (kid) =>
          capsules.opensProbe(await writer.sharedProbe(kid, await capsules.sealProbe(kid)))
        )
      )
      return answers.every(Boolean)
    } catch (error) {
      if (error instanceof AuthUnavailableException) return true
      throw error
    }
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

  /** O pedido no formato do escritor; outra época ou um segredo sem formato não renovam. */
  #presented({ refreshToken, writerEpoch, ...presented }: RefreshInput): PresentedSecret {
    const secretDigest = refreshDigest(refreshToken)
    if (!secretDigest || writerEpoch !== this.#engine.writerEpoch) throw new SessionEndedException()
    return { ...presented, secretDigest }
  }

  /** Pede a troca ao escritor e conta o que aconteceu. */
  async #exchange(operation: 'rotate' | 'resume', ...request: Parameters<RefreshWriter['rotate']>) {
    try {
      const outcome = await this.#engine.writer[operation](...request)
      serviceCounters.add(`renewal.${outcome.kind}`)
      return outcome
    } catch (error) {
      // NOTE: ninguém sabe se a troca aconteceu; é o caso que a pessoa pode retomar
      serviceCounters.add('renewal.uncertain')
      throw error
    }
  }

  async #renew(operation: 'rotate' | 'resume', input: RefreshInput): Promise<IssuedSession> {
    const { tokens, capsules, writerEpoch } = this.#engine
    const presented = this.#presented(input)
    const { userId, familyId, contextId, binding, browserKey, generation } = presented
    const identity = tokens.newIdentity()
    const refreshToken = newRefreshSecret()
    const linksOf = (accessTokenId: string): CapsuleLinks => ({
      ...{ userId, familyId, contextId, writerEpoch, binding, browserKey, generation },
      previousDigest: presented.secretDigest,
      accessTokenId,
    })

    const outcome = await this.#exchange(operation, presented, {
      secretDigest: refreshDigest(refreshToken)!,
      capsule: await capsules.seal(refreshToken, linksOf(identity.accessTokenId)),
      ...identity,
    })
    if (outcome.kind !== 'rotated' && outcome.kind !== 'recovered') {
      return this.#refuse(outcome, presented)
    }

    const { role, loginAt, idleExpiresAt, absoluteExpiresAt, rotatedAt } = outcome
    const subject = {
      ...{ userId, role, familyId, contextId, binding, browserKey },
      ...{ loginAt, idleExpiresAt, absoluteExpiresAt },
    }
    const renewed = { generation: outcome.generation, issuedAt: rotatedAt }
    if (outcome.kind === 'rotated') {
      return this.#issueRenewed(subject, { ...renewed, refreshToken, identity })
    }

    const { capsule, secretDigest, accessTokenId, accessKeyId } = outcome
    const recovered = await capsules.open(capsule, linksOf(accessTokenId), secretDigest)
    if (!recovered) {
      // NOTE: chave diferente nesta réplica ou cópia de outra troca: é falha de operação, e
      // nunca se entrega o candidato novo no lugar
      logger.fatal({ event: 'refresh_capsule_unreadable' }, 'could not open a recovery capsule')
      throw new AuthUnavailableException()
    }
    return this.#issueRenewed(subject, {
      ...renewed,
      refreshToken: recovered,
      identity: { accessTokenId, accessKeyId },
    })
  }

  async #refuse(
    outcome: Exclude<RenewalOutcome, { kind: 'rotated' | 'recovered' }>,
    { userId, familyId }: PresentedSecret
  ): Promise<never> {
    switch (outcome.kind) {
      case 'held':
        throw new RevocationPendingException()
      case 'ended':
        throw new SessionEndedException()
      case 'early':
        throw new RefreshNotDueException()
      case 'unrecoverable':
        await this.#endLost(userId, familyId)
        throw new RefreshRecoveryExpiredException()
      case 'incident':
        await this.#engine.incidents.revokeAll({ ...outcome, userId })
        throw outcome.reason === 'REUSED'
          ? new RefreshReusedException()
          : new SessionEndedException()
      default: {
        const unhandled: never = outcome
        return unhandled
      }
    }
  }

  /** Ninguém tem o segredo que vale: sem isto, a sessão ficaria aberta até vencer. */
  async #endLost(userId: string, familyId: string): Promise<void> {
    await db.transaction(async (trx) => {
      // NOTE: a conta antes da sessão, a mesma ordem das demais mudanças
      await User.query({ client: trx }).select('id').where('id', userId).forUpdate()
      await this.end(userId, { reason: SessionRevocationReason.RECOVERY_EXPIRED, familyId }, trx)
    })
  }

  /** Depois da troca, qualquer falha é incerta: o segredo antigo já não vale. */
  async #issueRenewed(
    subject: AccessTokenSubject,
    renewed: {
      refreshToken: string
      generation: number
      issuedAt: number
      identity: AccessTokenIdentity
    }
  ): Promise<IssuedSession> {
    try {
      return await this.#issue(subject, renewed)
    } catch (error) {
      logger.error(
        { err: error, event: 'refresh_issue_failed' },
        'could not sign a renewed session'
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
      identity,
    }: {
      refreshToken: string
      generation: number
      issuedAt: number
      identity?: AccessTokenIdentity
    }
  ): Promise<IssuedSession> {
    const { accessToken, accessExpiresAt } = await this.#engine.tokens.issue(
      subject,
      issuedAt,
      identity
    )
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
