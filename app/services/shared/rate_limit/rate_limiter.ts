import { PACE_POLICIES, WINDOW_POLICIES } from '#constants/rate_limit'
import type { PacePolicyName, RateLimitPolicyName, WindowPolicyName } from '#constants/rate_limit'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import { LocalPaceLimiter } from '#services/shared/rate_limit/local_pace_limiter'
import env from '#start/env'
import type { PaceRate, RateLimitDecision, WindowRate } from '#types/services/shared/rate_limit'
import logger from '@adonisjs/core/services/logger'
import type { Redis } from 'ioredis'
import { createHmac } from 'node:crypto'

const PACE_WINDOW_SECONDS = 60
const MIN_RETRY_AFTER_SECONDS = 1
/**
 * Parte do ritmo normal que cada processo aceita sozinho com o Dragonfly fora do ar. Um
 * endereço pode ser uma igreja inteira, espalhada por todas as réplicas; uma pessoa ou
 * sessão mantém o próprio limite, senão abrir uma página já o esgotaria.
 */
const LOCAL_FALLBACK_SHARE = { ip: 0.1, user: 1, session: 1 } as const
/** Um aviso por minuto durante a queda, em vez de um por requisição. */
const OUTAGE_LOG_INTERVAL_MS = 60_000

// NOTE: conta e garante a expiração no mesmo passo. O TTL só é definido uma vez:
// tentativas recusadas não prolongam a janela.
const FIXED_WINDOW_SCRIPT = `
  local attempts = redis.call('INCR', KEYS[1])
  local ttl = redis.call('PTTL', KEYS[1])

  if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
  end

  return {attempts, ttl}
`

const isPace = (name: RateLimitPolicyName): name is PacePolicyName =>
  Object.hasOwn(PACE_POLICIES, name)

/**
 * Limitador distribuído (ADR-0047): decide se um pedido cabe na política, com o
 * mesmo saldo em todas as réplicas. O ritmo usa o `CL.THROTTLE` nativo do
 * Dragonfly, que repõe permissões continuamente em vez de zerar o contador na
 * virada do minuto. As políticas por identidade usam janela fixa.
 */
export class RateLimiter {
  #redis: Redis
  #connecting?: Promise<void>
  readonly #local = new LocalPaceLimiter()
  #lastOutageLog = 0

  /** @param redis Conexão exclusiva do limitador (`failFastConnection`). */
  constructor(redis: Redis) {
    this.#redis = redis
    // NOTE: sem listener, o ioredis escreve cada reconexão falha direto no console
    this.#redis.on('error', (error) => this.#logOutage(error))
  }

  /**
   * Consome uma permissão da política para `subject`.
   *
   * @param name Política de `PACE_POLICIES` ou `WINDOW_POLICIES`.
   * @param subject Valor contado (IP, id, e-mail); só o HMAC dele vira chave.
   * @returns Permitido, ou a espera em segundos até a próxima permissão.
   * @throws {AuthUnavailableException} Dragonfly fora do ar numa política `deny`.
   * @example
   * const decision = await limiter.consume('login_ip', resolveClientIp(request))
   */
  async consume(name: RateLimitPolicyName, subject: string): Promise<RateLimitDecision> {
    try {
      await this.#ensureConnected()
      return isPace(name)
        ? await this.#consumePace(name, subject)
        : await this.#consumeWindow(name, subject)
    } catch (error) {
      this.#logOutage(error)
      return this.#decideWithoutDragonfly(name, subject)
    }
  }

  /** Encerra a conexão do limitador (desligamento do processo). */
  async quit(): Promise<void> {
    // NOTE: `quit` numa conexão que nunca abriu falharia; `disconnect` só fecha
    if (this.#redis.status === 'ready') await this.#redis.quit()
    else this.#redis.disconnect()
  }

  /** Corta a conexão sem esperar resposta, quando `quit` não termina. */
  disconnect(): void {
    this.#redis.disconnect()
  }

  async #consumePace(name: PacePolicyName, subject: string): Promise<RateLimitDecision> {
    const { perMinute, burst } = this.#paceOf(name)
    // NOTE: o Dragonfly admite `max_burst + 1` pedidos de imediato
    const reply = await this.#redis.call(
      'CL.THROTTLE',
      this.#key(name, subject),
      burst - 1,
      perMinute,
      PACE_WINDOW_SECONDS,
      1
    )
    const [limited, , , retryAfter] = this.#integers(reply, 5)
    if (limited === 0) return { allowed: true }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(MIN_RETRY_AFTER_SECONDS, retryAfter),
    }
  }

  async #consumeWindow(name: WindowPolicyName, subject: string): Promise<RateLimitDecision> {
    const { limit, windowSeconds } = this.#windowOf(name)
    const reply = await this.#redis.eval(
      FIXED_WINDOW_SCRIPT,
      1,
      this.#key(name, subject),
      windowSeconds * 1000
    )
    const [attempts, ttlMs] = this.#integers(reply, 2)
    if (attempts <= limit) return { allowed: true }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(MIN_RETRY_AFTER_SECONDS, Math.ceil(ttlMs / 1000)),
    }
  }

  #decideWithoutDragonfly(name: RateLimitPolicyName, subject: string): RateLimitDecision {
    if (!isPace(name)) return this.#decideWindowWithoutDragonfly(name)
    if (PACE_POLICIES[name].fallback === 'deny') throw new AuthUnavailableException()
    return this.#local.consume(this.#key(name, subject), this.#localRateOf(name))
  }

  #decideWindowWithoutDragonfly(name: WindowPolicyName): RateLimitDecision {
    if (WINDOW_POLICIES[name].fallback === 'allow') return { allowed: true }
    throw new AuthUnavailableException()
  }

  /**
   * Espera só a conexão inicial (`connectTimeout`). Depois disso o ioredis
   * reconecta sozinho, e um pedido durante a queda falha na hora.
   */
  async #ensureConnected(): Promise<void> {
    if (this.#redis.status === 'wait') {
      this.#connecting = this.#redis.connect().finally(() => (this.#connecting = undefined))
    }
    await this.#connecting
  }

  #paceOf(name: PacePolicyName): PaceRate {
    return env.get('RATE_LIMIT_OVERRIDES')[name] ?? PACE_POLICIES[name]
  }

  #windowOf(name: WindowPolicyName): WindowRate {
    return env.get('RATE_LIMIT_OVERRIDES')[name] ?? WINDOW_POLICIES[name]
  }

  #localRateOf(name: PacePolicyName): PaceRate {
    const { perMinute, burst } = this.#paceOf(name)
    const part = LOCAL_FALLBACK_SHARE[PACE_POLICIES[name].subject]
    const share = (value: number) => Math.max(1, Math.floor(value * part))
    return { perMinute: share(perMinute), burst: share(burst) }
  }

  #logOutage(error: unknown): void {
    const now = Date.now()
    if (now - this.#lastOutageLog < OUTAGE_LOG_INTERVAL_MS) return
    this.#lastOutageLog = now
    logger.error({ err: error, event: 'rate_limiter_unavailable' }, 'rate limiter unavailable')
  }

  #key(name: string, subject: string): string {
    const secret = env.get('AUTH_RATE_LIMIT_KEY') ?? env.get('APP_KEY')
    const digest = createHmac('sha256', secret.release())
      .update(`rate-limit:${name}:${subject}`)
      .digest('base64url')
    return `rl:${env.get('NODE_ENV')}:${name}:${digest}`
  }

  #integers(reply: unknown, length: number): number[] {
    const values = Array.isArray(reply) ? reply.map(Number) : []
    if (values.length !== length || !values.every(Number.isInteger)) {
      throw new Error('limitador: resposta do Dragonfly fora do contrato')
    }
    return values
  }
}
