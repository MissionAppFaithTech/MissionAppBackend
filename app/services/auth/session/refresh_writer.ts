import { WRITER_REMOVE_BATCH_SIZE } from '#constants/auth_session'
import { UserRole } from '#enums/user/user_role'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import RefreshUncertainException from '#exceptions/auth/refresh_uncertain_exception'
import {
  CREATE_SESSION_SCRIPT,
  RELEASE_HOLD_SCRIPT,
  ROTATE_SESSION_SCRIPT,
} from '#services/auth/session/refresh_writer_scripts'
import type {
  AccountHold,
  NewWriterSession,
  RefreshIncidentReason,
  RotationOutcome,
  RotationRequest,
} from '#types/services/auth/session'
import logger from '@adonisjs/core/services/logger'
import { ReplyError } from 'ioredis'
import type { Redis } from 'ioredis'
import { createHmac } from 'node:crypto'
import { v7 as uuidv7 } from 'uuid'

const HOLD_SCAN_COUNT = 1000
/** Um aviso por minuto durante a queda, em vez de um por pedido. */
const OUTAGE_LOG_INTERVAL_MS = 60_000

const ROLE_CODES: Record<UserRole, string> = {
  [UserRole.SUPPORTER]: 'U',
  [UserRole.MISSIONARY]: 'M',
  [UserRole.ADMIN]: 'A',
}
const ROLE_BY_CODE = new Map(Object.entries(ROLE_CODES).map(([role, code]) => [code, role]))

const INCIDENT_REASONS = new Set<string>(['REUSED', 'STALE_CONTEXT', 'CONFLICT'])
/** Recusas que não mudam nada no escritor. */
const REFUSALS = new Map<string, RotationOutcome>([
  ['ACCOUNT_HELD', { kind: 'held' }],
  ['ENDED', { kind: 'ended' }],
  ['UNBOUND', { kind: 'ended' }],
  ['INVALID', { kind: 'ended' }],
])

/** Comandos registrados com `defineCommand`. */
type WriterCommands = Redis & {
  createSession(...args: (string | number)[]): Promise<unknown>
  rotateSession(...args: (string | number)[]): Promise<unknown>
  releaseHold(...args: string[]): Promise<unknown>
}

/** Onde as chaves deste processo vivem no escritor. */
export type RefreshWriterNamespace = {
  environment: string
  epoch: string
  routingKey: string
}

/**
 * Escritor das sessões (ADR-0049): um Dragonfly só para decidir qual segredo de
 * renovação ainda vale. Troca, reuso e bloqueio da conta são decididos num script
 * atômico, então duas réplicas com o mesmo segredo nunca renovam as duas.
 *
 * Não diz se uma sessão foi revogada: essa resposta é sempre do PostgreSQL.
 */
export class RefreshWriter {
  readonly #redis: WriterCommands
  readonly #namespace: RefreshWriterNamespace
  #connecting?: Promise<void>
  #lastOutageLog = 0

  /**
   * @param redis Conexão exclusiva (`refreshWriterConnection`).
   * @param namespace Ambiente, época e chave de roteamento.
   */
  constructor(redis: Redis, namespace: RefreshWriterNamespace) {
    redis.defineCommand('createSession', { numberOfKeys: 2, lua: CREATE_SESSION_SCRIPT })
    redis.defineCommand('rotateSession', { numberOfKeys: 2, lua: ROTATE_SESSION_SCRIPT })
    redis.defineCommand('releaseHold', { numberOfKeys: 1, lua: RELEASE_HOLD_SCRIPT })
    // NOTE: sem listener, o ioredis escreve cada reconexão falha direto no console
    redis.on('error', (error) => this.#logOutage(error))
    this.#redis = redis as WriterCommands
    this.#namespace = namespace
  }

  /**
   * Registra a sessão de uma entrada nova. Chame dentro da transação do login, antes
   * do commit, e nunca repita com o mesmo `familyId`.
   *
   * @param session Sessão a registrar.
   * @returns Os vencimentos, ou `held` se a conta tem um incidente aberto.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * const created = await writer.create({ userId, familyId, contextId, role, ... })
   */
  async create(
    session: NewWriterSession
  ): Promise<
    { kind: 'created'; idleExpiresAt: number; absoluteExpiresAt: number } | { kind: 'held' }
  > {
    const { userId, familyId } = session
    const reply = await this.#run(() =>
      this.#redis.createSession(
        this.#sessionKey(userId, familyId),
        this.#holdKey(userId),
        session.secretDigest,
        session.loginAt,
        session.binding.toString('hex'),
        session.contextId,
        userId,
        ROLE_CODES[session.role]
      )
    )
    const [status, idle, cap] = this.#texts(reply)
    if (status === 'ACCOUNT_HELD') return { kind: 'held' }
    if (status !== 'CREATED') throw this.#outOfContract('create', status)
    return {
      kind: 'created',
      idleExpiresAt: this.#seconds(idle),
      absoluteExpiresAt: this.#seconds(cap),
    }
  }

  /**
   * Troca o segredo de uma sessão. O apresentado deixa de valer no mesmo instante.
   *
   * @param request Segredo atual, candidato e vínculo do navegador.
   * @returns A troca, o incidente aberto por um segredo já usado, ou a recusa.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} O pedido saiu e a resposta não voltou.
   * @example
   * const outcome = await writer.rotate({ userId, familyId, generation, ... })
   */
  async rotate(request: RotationRequest): Promise<RotationOutcome> {
    const { userId, familyId } = request
    await this.#ensureReady()
    let reply: unknown
    try {
      reply = await this.#redis.rotateSession(
        this.#sessionKey(userId, familyId),
        this.#holdKey(userId),
        request.generation,
        request.secretDigest,
        request.nextSecretDigest,
        request.binding.toString('hex'),
        request.contextId,
        userId,
        uuidv7(),
        'ROTATE'
      )
    } catch (error) {
      this.#logOutage(error)
      // NOTE: uma recusa do próprio Dragonfly prova que a troca, última escrita do
      // script, não aconteceu; sem resposta, não há como saber
      throw error instanceof ReplyError
        ? new AuthUnavailableException()
        : new RefreshUncertainException()
    }
    return this.#rotationOutcome(this.#texts(reply), userId)
  }

  /**
   * Impede que sessões voltem a renovar. Chame antes do commit da revogação: sem
   * confirmação, a transação precisa ser desfeita.
   *
   * @param userId Titular das sessões.
   * @param familyIds Sessões a remover; as que já não existem não são erro.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * await writer.remove(user.id, [session.id])
   */
  async remove(userId: string, familyIds: readonly string[]): Promise<void> {
    for (let start = 0; start < familyIds.length; start += WRITER_REMOVE_BATCH_SIZE) {
      const batch = familyIds.slice(start, start + WRITER_REMOVE_BATCH_SIZE)
      await this.#run(() =>
        this.#redis.del(...batch.map((familyId) => this.#sessionKey(userId, familyId)))
      )
    }
  }

  /**
   * Libera a conta depois que o incidente foi gravado e as sessões dele removidas.
   *
   * @param hold Incidente concluído.
   * @returns `false` se a conta está bloqueada por outro incidente, que continua.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * await writer.releaseHold({ incidentId, userId })
   */
  async releaseHold({ incidentId, userId }: AccountHold): Promise<boolean> {
    const reply = await this.#run(() =>
      this.#redis.releaseHold(this.#holdKey(userId), `${incidentId}:${userId}`)
    )
    return reply !== 'OTHER'
  }

  /**
   * Contas bloqueadas agora. Percorre as chaves do escritor: só para a conciliação
   * periódica, nunca para autorizar um pedido.
   *
   * @returns Um bloqueio por conta.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * for (const hold of await writer.holds()) await incidents.settle(hold)
   */
  async holds(): Promise<AccountHold[]> {
    const found: AccountHold[] = []
    for (const key of await this.#holdKeys()) {
      const value = await this.#run(() => this.#redis.get(key))
      if (!value) continue
      const [incidentId, userId] = value.split(':')
      found.push({ incidentId, userId })
    }
    return found
  }

  /**
   * @returns Nada; falha se o escritor não responde.
   * @throws {AuthUnavailableException} Escritor fora do ar.
   */
  async ping(): Promise<void> {
    await this.#run(() => this.#redis.ping())
  }

  /** Encerra a conexão (desligamento do processo). */
  async quit(): Promise<void> {
    // NOTE: `quit` numa conexão que nunca abriu falharia; `disconnect` só fecha
    if (this.#redis.status === 'ready') await this.#redis.quit()
    else this.#redis.disconnect()
  }

  /** Corta a conexão sem esperar resposta, quando `quit` não termina. */
  disconnect(): void {
    this.#redis.disconnect()
  }

  async #holdKeys(): Promise<Set<string>> {
    const { environment, epoch } = this.#namespace
    const pattern = `hold:${environment}:${epoch}:*`
    const keys = new Set<string>()
    let cursor = '0'
    do {
      const [next, page] = await this.#run(() =>
        this.#redis.scan(cursor, 'MATCH', pattern, 'COUNT', HOLD_SCAN_COUNT)
      )
      for (const key of page) keys.add(key)
      cursor = next
    } while (cursor !== '0')
    return keys
  }

  #rotationOutcome(reply: string[], userId: string): RotationOutcome {
    const [status] = reply
    if (status === 'ROTATED') return this.#rotated(reply, userId)
    if (INCIDENT_REASONS.has(status)) {
      return { kind: 'incident', reason: status as RefreshIncidentReason, incidentId: reply[1] }
    }
    const refusal = REFUSALS.get(status)
    if (refusal) return refusal
    throw this.#outOfContract('rotate', status)
  }

  /** A troca já aconteceu: uma resposta estranha aqui é incerta, nunca "nada mudou". */
  #rotated(reply: string[], userId: string): RotationOutcome {
    const [, owner, code, cap, generation, idle, rotatedAt, loginAt] = reply
    const role = ROLE_BY_CODE.get(code) as UserRole | undefined
    const numbers = [generation, loginAt, rotatedAt, idle, cap].map(Number)
    if (owner !== userId || !role || !numbers.every(Number.isSafeInteger)) {
      this.#outOfContract('rotate', 'ROTATED')
      throw new RefreshUncertainException()
    }
    const [newGeneration, startedAt, changedAt, idleExpiresAt, absoluteExpiresAt] = numbers
    return {
      kind: 'rotated',
      role,
      generation: newGeneration,
      loginAt: startedAt,
      rotatedAt: changedAt,
      idleExpiresAt,
      absoluteExpiresAt,
    }
  }

  async #run<T>(command: () => Promise<T>): Promise<T> {
    await this.#ensureReady()
    try {
      return await command()
    } catch (error) {
      this.#logOutage(error)
      throw new AuthUnavailableException()
    }
  }

  /**
   * Espera só a conexão inicial. Depois o ioredis reconecta sozinho, e um pedido
   * durante a queda é recusado antes de sair: assim se sabe que nada foi trocado.
   */
  async #ensureReady(): Promise<void> {
    try {
      if (this.#redis.status === 'wait') {
        this.#connecting = this.#redis.connect().finally(() => (this.#connecting = undefined))
      }
      await this.#connecting
    } catch (error) {
      this.#logOutage(error)
    }
    if (this.#redis.status !== 'ready') throw new AuthUnavailableException()
  }

  #tag(userId: string): string {
    return createHmac('sha256', this.#namespace.routingKey).update(userId).digest('hex')
  }

  #sessionKey(userId: string, familyId: string): string {
    const { environment, epoch } = this.#namespace
    return `rt:${environment}:${epoch}:{${this.#tag(userId)}}:${familyId}`
  }

  #holdKey(userId: string): string {
    const { environment, epoch } = this.#namespace
    return `hold:${environment}:${epoch}:{${this.#tag(userId)}}`
  }

  #texts(reply: unknown): string[] {
    if (!Array.isArray(reply)) throw this.#outOfContract('script', typeof reply)
    return reply.map(String)
  }

  #seconds(value: string): number {
    const seconds = Number(value)
    if (!Number.isSafeInteger(seconds) || seconds < 0) throw this.#outOfContract('script', 'number')
    return seconds
  }

  /** Resposta inesperada: registra sem credenciais e recusa sem supor o que aconteceu. */
  #outOfContract(operation: string, status: string): AuthUnavailableException {
    logger.fatal(
      { event: 'refresh_writer_out_of_contract', operation, status },
      'refresh writer answered out of contract'
    )
    return new AuthUnavailableException()
  }

  #logOutage(error: unknown): void {
    const now = Date.now()
    if (now - this.#lastOutageLog < OUTAGE_LOG_INTERVAL_MS) return
    this.#lastOutageLog = now
    logger.error({ err: error, event: 'refresh_writer_unavailable' }, 'refresh writer unavailable')
  }
}
