import {
  ACCESS_TTL_SECONDS,
  REFRESH_RECOVERY_MS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '#constants/auth_session'
import { refreshWriterConnection } from '#config/redis'
import { UserRole } from '#enums/user/user_role'
import { accessTokenConfig } from '#services/auth/session/session_config'
import env from '#start/env'
import { RefreshWriter } from '#services/auth/session/refresh_writer'
import type {
  NewWriterSession,
  PresentedSecret,
  RenewalCandidate,
} from '#types/services/auth/session'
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
  /** Aceita renovar a qualquer momento: sem isso, cada teste esperaria 90 minutos. */
  readonly writer = this.replica()

  /** Outra réplica da API: mesma configuração, outra conexão. */
  replica(options: RedisOptions = {}, renewalWindowSeconds = ACCESS_TTL_SECONDS): RefreshWriter {
    return new RefreshWriter(this.#connect(options), this.namespace, { renewalWindowSeconds })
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
      `${lastUsedAt}000`,
      loginAt,
      loginAt + SESSION_ABSOLUTE_SECONDS,
      session.binding.toString('hex'),
      session.contextId,
      session.userId,
      { SUPPORTER: 'U', MISSIONARY: 'M', ADMIN: 'A' }[session.role],
      session.browserKey.toString('hex'),
      rotated ? randomUUID() : '-',
      rotated ? 'k1' : '-',
      rotated ? lastUsedAt * 1000 + REFRESH_RECOVERY_MS : 0,
    ].join(':')
    // NOTE: sem vencimento, para provar que o limite vem do script e não da chave
    await this.raw.set(this.sessionKey(session), value)
    session.generation = rotated ? 1 : 0
    session.loginAt = loginAt
  }

  /** Como se a sessão inteira tivesse acontecido este tempo antes. */
  async elapse(session: TestSession, milliseconds: number) {
    await ageRecord(this.raw, this.sessionKey(session), milliseconds)
  }

  capsuleKey(session: Pick<TestSession, 'userId' | 'familyId'>, generation: number): string {
    return `${this.sessionKey(session).replace(/^rt/, 'rec')}:${generation}`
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

/** Desloca para o passado todos os horários de um registro do escritor. */
export async function ageRecord(redis: Redis, key: string, milliseconds: number): Promise<void> {
  const fields = (await redis.get(key))!.split(':')
  const seconds = Math.ceil(milliseconds / 1000)
  const [changed, start, cap, limit] = [3, 4, 5, 13]
  for (const field of [changed, limit]) {
    fields[field] = String(Math.max(0, Number(fields[field]) - milliseconds))
  }
  for (const field of [start, cap]) fields[field] = String(Number(fields[field]) - seconds)
  await redis.set(key, fields.join(':'))
}

/** O mesmo que `WriterSandbox.elapse`, para uma sessão do escritor do servidor de teste. */
export async function ageSession(
  { sub, fid }: { sub: string; fid: string },
  milliseconds: number
): Promise<void> {
  const redis = new Redis({ ...refreshWriterConnection, enableOfflineQueue: true })
  try {
    const routingKey = env.get('REFRESH_ROUTING_KEY')!.release().trim()
    const tag = createHmac('sha256', routingKey).update(sub).digest('hex')
    const { writerEpoch } = accessTokenConfig()
    await ageRecord(redis, `rt:${env.get('NODE_ENV')}:${writerEpoch}:{${tag}}:${fid}`, milliseconds)
  } finally {
    redis.disconnect()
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
    browserKey: randomBytes(32),
    loginAt: nowInSeconds(),
    secret,
    generation: 0,
    ...overrides,
  }
}

/** O segredo atual da sessão, apresentado pelo navegador dela. */
export function presentedBy(
  session: TestSession,
  overrides: Partial<PresentedSecret> = {}
): PresentedSecret {
  return {
    userId: session.userId,
    familyId: session.familyId,
    contextId: session.contextId,
    binding: session.binding,
    browserKey: session.browserKey,
    generation: session.generation,
    secretDigest: refreshDigest(session.secret)!,
    ...overrides,
  }
}

export function newCandidate(overrides: Partial<RenewalCandidate> = {}): RenewalCandidate {
  return {
    secretDigest: refreshDigest(newRefreshSecret())!,
    capsule: `copia.${randomUUID()}`,
    accessTokenId: randomUUID(),
    accessKeyId: 'k1',
    ...overrides,
  }
}

/** Argumentos de uma renovação com o segredo atual e um candidato novo. */
export const renewalOf = (
  session: TestSession,
  presented: Partial<PresentedSecret> = {}
): [PresentedSecret, RenewalCandidate] => [presentedBy(session, presented), newCandidate()]

export const idleLimit = (lastUsedAt: number) => lastUsedAt + SESSION_IDLE_SECONDS
