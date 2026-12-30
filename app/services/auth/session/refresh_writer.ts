import { RENEWAL_WINDOW_SECONDS, WRITER_REMOVE_BATCH_SIZE } from '#constants/auth_session'
import { UserRole } from '#enums/user/user_role'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import RefreshUncertainException from '#exceptions/auth/refresh_uncertain_exception'
import {
  CREATE_SESSION_SCRIPT,
  RELEASE_HOLD_SCRIPT,
  RENEW_SESSION_SCRIPT,
} from '#services/auth/session/refresh_writer_scripts'
import type {
  AccountHold,
  NewWriterSession,
  PresentedSecret,
  RefreshIncidentReason,
  RenewalCandidate,
  RenewalOutcome,
  RenewedState,
  SecretStatus,
} from '#types/services/auth/session'
import type { MemoryUsage } from '#types/services/shared/memory_guard'
import type { DragonflyVitals } from '#types/services/shared/service_monitor'
import { readDragonflyVitals } from '#utils/dragonfly_vitals'
import { memoryUsageOf } from '#utils/memory_usage'
import logger from '@adonisjs/core/services/logger'
import { ReplyError } from 'ioredis'
import type { Redis } from 'ioredis'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { v7 as uuidv7 } from 'uuid'

const HOLD_SCAN_COUNT = 1000
/** Um aviso por minuto durante a queda, em vez de um por pedido. */
const OUTAGE_LOG_INTERVAL_MS = 60_000
/** Cobre uma piscada da conexão sem segurar os pedidos numa queda de verdade. */
const RECONNECT_WAIT_MS = 400

const ROLE_CODES: Record<UserRole, string> = {
  [UserRole.SUPPORTER]: 'U',
  [UserRole.MISSIONARY]: 'M',
  [UserRole.ADMIN]: 'A',
}
const ROLE_BY_CODE = new Map(Object.entries(ROLE_CODES).map(([role, code]) => [code, role]))

const INCIDENT_REASONS = new Set<string>(['REUSED', 'STALE_CONTEXT'])
/** Estados do ioredis entre uma conexão que caiu e a próxima. */
const RECONNECTING = new Set<string>(['close', 'reconnecting', 'connecting', 'connect'])
/** Respostas que não mudam nada no escritor. */
const REFUSALS = new Map<string, RenewalOutcome>([
  ['ACCOUNT_HELD', { kind: 'held' }],
  ['EARLY', { kind: 'early' }],
  ['UNRECOVERABLE', { kind: 'unrecoverable' }],
  ['ENDED', { kind: 'ended' }],
  ['UNBOUND', { kind: 'ended' }],
  ['MISMATCH', { kind: 'ended' }],
  ['INVALID', { kind: 'ended' }],
])
const STATUSES = new Map<string, SecretStatus>([
  ['CURRENT', 'current'],
  ['RECOVERABLE', 'recoverable'],
  ['OLD_CHECK', 'old'],
  ['ACCOUNT_HELD', 'held'],
  ['ENDED', 'ended'],
  ['UNBOUND', 'ended'],
  ['MISMATCH', 'ended'],
  ['INVALID', 'ended'],
])

/** Comandos registrados com `defineCommand`. */
type WriterCommands = Redis & {
  createSession(...args: (string | number)[]): Promise<unknown>
  renewSession(...args: (string | number)[]): Promise<unknown>
  releaseHold(...args: string[]): Promise<unknown>
}

/** Onde as chaves deste processo vivem no escritor. */
export type RefreshWriterNamespace = {
  environment: string
  epoch: string
  routingKey: string
}

/**
 * Escritor das sessões (ADR-0049 e ADR-0050): um Dragonfly só para decidir qual
 * segredo de renovação ainda vale. Troca, reentrega, reuso e bloqueio da conta são
 * decididos num script atômico: duas réplicas com o mesmo segredo fazem uma troca só.
 *
 * Não diz se uma sessão foi revogada: essa resposta é sempre do PostgreSQL.
 */
export class RefreshWriter {
  readonly #redis: WriterCommands
  readonly #namespace: RefreshWriterNamespace
  readonly #renewalWindow: number
  #connecting?: Promise<void>
  #reconnecting?: Promise<unknown>
  #lastOutageLog = 0

  /**
   * @param redis Conexão exclusiva (`refreshWriterConnection`).
   * @param namespace Ambiente, época e chave de roteamento.
   * @param options.renewalWindowSeconds Quanto antes do fim do access se pode renovar.
   */
  constructor(
    redis: Redis,
    namespace: RefreshWriterNamespace,
    { renewalWindowSeconds = RENEWAL_WINDOW_SECONDS }: { renewalWindowSeconds?: number } = {}
  ) {
    redis.defineCommand('createSession', { numberOfKeys: 2, lua: CREATE_SESSION_SCRIPT })
    redis.defineCommand('renewSession', { numberOfKeys: 3, lua: RENEW_SESSION_SCRIPT })
    redis.defineCommand('releaseHold', { numberOfKeys: 1, lua: RELEASE_HOLD_SCRIPT })
    // NOTE: sem listener, o ioredis escreve cada reconexão falha direto no console
    redis.on('error', (error) => this.#logOutage(error))
    this.#redis = redis as WriterCommands
    this.#namespace = namespace
    this.#renewalWindow = renewalWindowSeconds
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
        ROLE_CODES[session.role],
        session.browserKey.toString('hex')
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
   * Renovação comum: troca o segredo, que deixa de valer no mesmo instante. Se ele já foi
   * trocado há menos de 30 s, devolve o resultado daquela troca; depois disso, apresentá-lo
   * bloqueia a conta.
   *
   * @param presented Segredo atual e navegador.
   * @param candidate O que passa a valer se a troca acontecer.
   * @returns A troca, o resultado de uma anterior, o incidente aberto ou a recusa.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} O pedido saiu e a resposta não voltou.
   * @example
   * const outcome = await writer.rotate({ userId, familyId, ... }, candidate)
   */
  rotate(presented: PresentedSecret, candidate: RenewalCandidate): Promise<RenewalOutcome> {
    return this.#renew('ROTATE', presented, candidate)
  }

  /**
   * Repete uma renovação cuja resposta se perdeu. Igual a `rotate`, mas um segredo antigo
   * nunca bloqueia a conta: vir tarde não é sinal de roubo.
   *
   * @param presented O mesmo segredo do pedido perdido.
   * @param candidate O que passa a valer se a troca ainda não aconteceu.
   * @returns Como em `rotate`, com `unrecoverable` no lugar do incidente.
   * @throws {AuthUnavailableException} O pedido não chegou ao escritor: nada mudou.
   * @throws {RefreshUncertainException} O pedido saiu e a resposta não voltou.
   * @example
   * const outcome = await writer.resume(presented, candidate)
   */
  resume(presented: PresentedSecret, candidate: RenewalCandidate): Promise<RenewalOutcome> {
    return this.#renew('RESUME', presented, candidate)
  }

  /**
   * Diz em que estado está um segredo, sem escrever nada no escritor.
   *
   * @param presented Segredo e navegador.
   * @returns O estado, que pode mudar logo depois: nunca autoriza uma troca.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * if ((await writer.check(presented)) === 'recoverable') await writer.resume(presented, next)
   */
  async check(presented: PresentedSecret): Promise<SecretStatus> {
    const reply = await this.#run(() =>
      this.#redis.renewSession(...this.#renewalArguments('CHECK', presented))
    )
    const [answer] = this.#texts(reply)
    const status = STATUSES.get(answer)
    if (!status) throw this.#outOfContract('check', answer)
    return status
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
   * Guarda a primeira cópia de prova de uma chave de recuperação e a devolve a todas as
   * réplicas. Uma chave trocada precisa de um `kid` novo.
   *
   * @param kid Chave da cópia.
   * @param probe Cópia desta réplica, usada só se ainda não há nenhuma.
   * @returns A cópia que vale para todas.
   * @throws {AuthUnavailableException} Sem confirmação do escritor.
   * @example
   * const shared = await writer.sharedProbe('r1', await capsules.sealProbe('r1'))
   */
  async sharedProbe(kid: string, probe: string): Promise<string> {
    const { environment, epoch } = this.#namespace
    const key = `probe:${environment}:${epoch}:${kid}`
    return this.#run(async () => {
      await this.#redis.set(key, probe, 'NX')
      return String(await this.#redis.get(key))
    })
  }

  /**
   * @returns Nada; falha se o escritor não responde.
   * @throws {AuthUnavailableException} Escritor fora do ar.
   */
  async ping(): Promise<void> {
    await this.#run(() => this.#redis.ping())
  }

  /**
   * @returns Memória em uso e limite do escritor.
   * @throws {AuthUnavailableException} Escritor fora do ar.
   */
  async memoryUsage(): Promise<MemoryUsage> {
    return memoryUsageOf(await this.#run(() => this.#redis.info('memory')))
  }

  /**
   * @returns O que o escritor conta sobre si, depois de gravar e ler de verdade.
   * @throws {AuthUnavailableException} Escritor fora do ar.
   */
  async vitals(): Promise<DragonflyVitals> {
    return this.#run(() => readDragonflyVitals(this.#redis))
  }

  /**
   * @returns Quantas chaves o escritor guarda: uma por sessão que ainda pode ser renovada,
   *   e mais as poucas cópias de recuperação e bloqueios do momento.
   * @throws {AuthUnavailableException} Escritor fora do ar.
   */
  async size(): Promise<number> {
    return this.#run(() => this.#redis.dbsize())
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

  #renewalArguments(operation: 'CHECK' | 'RESUME' | 'ROTATE', presented: PresentedSecret) {
    const { userId, familyId, generation } = presented
    return [
      this.#sessionKey(userId, familyId),
      this.#holdKey(userId),
      this.#capsuleKey(userId, familyId, generation),
      operation,
      generation,
      presented.secretDigest,
      presented.binding.toString('hex'),
      presented.browserKey.toString('hex'),
      presented.contextId,
      userId,
      this.#renewalWindow,
    ]
  }

  async #renew(
    operation: 'RESUME' | 'ROTATE',
    presented: PresentedSecret,
    candidate: RenewalCandidate
  ): Promise<RenewalOutcome> {
    await this.#ensureReady()
    let reply: unknown
    try {
      reply = await this.#redis.renewSession(
        ...this.#renewalArguments(operation, presented),
        candidate.secretDigest,
        uuidv7(),
        candidate.capsule,
        candidate.accessTokenId,
        candidate.accessKeyId
      )
    } catch (error) {
      this.#logOutage(error)
      // NOTE: uma recusa do próprio Dragonfly prova que a troca, última escrita do
      // script, não aconteceu; sem resposta, não há como saber
      throw error instanceof ReplyError
        ? new AuthUnavailableException()
        : new RefreshUncertainException()
    }
    return this.#renewalOutcome(this.#texts(reply), presented.userId)
  }

  #renewalOutcome(reply: string[], userId: string): RenewalOutcome {
    const [status] = reply
    if (status === 'ROTATED') return { kind: 'rotated', ...this.#renewedState(reply, userId) }
    if (status === 'RECOVERED') {
      const [capsule, secretDigest, accessTokenId, accessKeyId] = reply.slice(8)
      const state = this.#renewedState(reply, userId)
      return { kind: 'recovered', ...state, capsule, secretDigest, accessTokenId, accessKeyId }
    }
    if (INCIDENT_REASONS.has(status)) {
      return { kind: 'incident', reason: status as RefreshIncidentReason, incidentId: reply[1] }
    }
    const refusal = REFUSALS.get(status)
    if (refusal) return refusal
    throw this.#outOfContract('renew', status)
  }

  /** A troca já aconteceu: uma resposta estranha aqui é incerta, nunca "nada mudou". */
  #renewedState(reply: string[], userId: string): RenewedState {
    const [status, owner, code, cap, generation, idle, rotatedAt, loginAt] = reply
    const role = ROLE_BY_CODE.get(code) as UserRole | undefined
    const numbers = [generation, loginAt, rotatedAt, idle, cap].map(Number)
    if (owner !== userId || !role || !numbers.every(Number.isSafeInteger)) {
      this.#outOfContract('renew', status)
      throw new RefreshUncertainException()
    }
    const [newGeneration, startedAt, changedAt, idleExpiresAt, absoluteExpiresAt] = numbers
    return {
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
   * Espera a conexão inicial ou, por um instante, a volta de uma que piscou. Nada foi
   * enviado ainda: numa queda maior, a recusa prova que nada foi trocado.
   */
  async #ensureReady(): Promise<void> {
    try {
      if (this.#redis.status === 'wait') {
        this.#connecting = this.#redis.connect().finally(() => (this.#connecting = undefined))
      }
      await this.#connecting
      if (RECONNECTING.has(this.#redis.status)) await this.#reconnection()
    } catch (error) {
      this.#logOutage(error)
    }
    if (this.#redis.status !== 'ready') throw new AuthUnavailableException()
  }

  /** Uma espera só, dividida por todos os pedidos que chegam durante a queda. */
  #reconnection(): Promise<unknown> {
    this.#reconnecting ??= once(this.#redis, 'ready', {
      signal: AbortSignal.timeout(RECONNECT_WAIT_MS),
    }).finally(() => (this.#reconnecting = undefined))
    return this.#reconnecting
  }

  #tag(userId: string): string {
    return createHmac('sha256', this.#namespace.routingKey).update(userId).digest('hex')
  }

  #sessionKey(userId: string, familyId: string): string {
    const { environment, epoch } = this.#namespace
    return `rt:${environment}:${epoch}:{${this.#tag(userId)}}:${familyId}`
  }

  /** A cópia cifrada da troca que partiu desta geração. */
  #capsuleKey(userId: string, familyId: string, generation: number): string {
    const { environment, epoch } = this.#namespace
    return `rec:${environment}:${epoch}:{${this.#tag(userId)}}:${familyId}:${generation}`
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
