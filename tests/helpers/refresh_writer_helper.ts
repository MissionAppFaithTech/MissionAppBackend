import { SESSION_ABSOLUTE_SECONDS, SESSION_IDLE_SECONDS } from '#constants/auth_session'
import { refreshWriterConnection } from '#config/redis'
import { UserRole } from '#enums/user/user_role'
import { RefreshWriter } from '#services/auth/session/refresh_writer'
import type { NewWriterSession, RotationRequest } from '#types/services/auth/session'
import { browserBinding, newRefreshSecret, refreshDigest } from '#utils/session_secret'
import { Redis } from 'ioredis'
import type { RedisOptions } from 'ioredis'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'

const ROUTING_KEY = randomBytes(32).toString('hex')

export const nowInSeconds = () => Math.floor(Date.now() / 1000)

/** Sessão de teste, com o segredo em mãos para renová-la. */
type TestSession = NewWriterSession & { secret: string; generation: number }

/**
 * Escritor real num espaço de chaves só deste grupo de testes, com atalhos para
 * preparar sessões e horários. Chame `close()` no fim.
 */
export class WriterSandbox {
  readonly namespace = {
    environment: 'test',
    epoch: `t-${randomUUID().slice(0, 18)}`,
    routingKey: ROUTING_KEY,
  }
  readonly #clients: Redis[] = []
  /** Inspeção direta das chaves; espera a conexão, ao contrário do escritor. */
  readonly raw = this.#connect({ enableOfflineQueue: true })
  readonly writer = new RefreshWriter(this.#connect(), this.namespace)

  /** Outra réplica da API: mesma configuração, outra conexão. */
  replica(options: RedisOptions = {}): RefreshWriter {
    return new RefreshWriter(this.#connect(options), this.namespace)
  }

  async signIn(overrides: Partial<NewWriterSession> = {}): Promise<TestSession> {
    const session = newSession(overrides)
    const created = await this.writer.create(session)
    if (created.kind !== 'created') throw new Error('a sessão de teste não foi criada')
    return session
  }

  /** Move o login e a última troca de uma sessão na geração zero para o passado. */
  async backdate(session: TestSession, times: { loginAt: number; lastUsedAt: number }) {
    const { loginAt, lastUsedAt } = times
    const rotated = lastUsedAt !== loginAt
    const value = [
      rotated ? 1 : 0,
      session.secretDigest,
      rotated ? refreshDigest(newRefreshSecret()) : '-',
      lastUsedAt,
      loginAt,
      loginAt + SESSION_ABSOLUTE_SECONDS,
      session.binding.toString('hex'),
      session.contextId,
      session.userId,
      { SUPPORTER: 'U', MISSIONARY: 'M', ADMIN: 'A' }[session.role],
    ].join(':')
    // NOTE: sem vencimento, para provar que o limite vem do script e não da chave
    await this.raw.set(this.sessionKey(session), value)
    session.generation = rotated ? 1 : 0
    session.loginAt = loginAt
  }

  sessionKey({ userId, familyId }: Pick<TestSession, 'userId' | 'familyId'>): string {
    const { environment, epoch } = this.namespace
    const tag = createHmac('sha256', ROUTING_KEY).update(userId).digest('hex')
    return `rt:${environment}:${epoch}:{${tag}}:${familyId}`
  }

  async close(): Promise<void> {
    try {
      const keys = await this.raw.keys(`*:test:${this.namespace.epoch}:*`)
      if (keys.length > 0) await this.raw.del(...keys)
    } finally {
      for (const client of this.#clients) client.disconnect()
    }
  }

  #connect(options: RedisOptions = {}): Redis {
    const client = new Redis({ ...refreshWriterConnection, lazyConnect: true, ...options })
    this.#clients.push(client)
    return client
  }
}

export function newSession(overrides: Partial<NewWriterSession> = {}): TestSession {
  const secret = newRefreshSecret()
  return {
    userId: randomUUID(),
    familyId: randomUUID(),
    contextId: randomUUID(),
    role: UserRole.SUPPORTER,
    secretDigest: refreshDigest(secret)!,
    binding: browserBinding(newRefreshSecret())!,
    loginAt: nowInSeconds(),
    secret,
    generation: 0,
    ...overrides,
  }
}

/** Pedido de renovação com o segredo atual da sessão e um candidato novo. */
export function rotationOf(
  session: TestSession,
  overrides: Partial<RotationRequest> = {}
): RotationRequest {
  return {
    userId: session.userId,
    familyId: session.familyId,
    contextId: session.contextId,
    binding: session.binding,
    generation: session.generation,
    secretDigest: refreshDigest(session.secret)!,
    nextSecretDigest: refreshDigest(newRefreshSecret())!,
    ...overrides,
  }
}

export const idleLimit = (lastUsedAt: number) => lastUsedAt + SESSION_IDLE_SECONDS
