import type { PaceRate, RateLimitDecision } from '#types/services/shared/rate_limit'

type Bucket = { tokens: number; updatedAt: number }

const MILLISECONDS_PER_MINUTE = 60_000
// NOTE: limita a memória sob uma enxurrada de chaves distintas (IPs)
const MAX_TRACKED_KEYS = 10_000

/**
 * Limite de contingência na memória deste processo, usado só nas leituras
 * enquanto o Dragonfly do limitador está fora do ar (ADR-0047). Não é
 * compartilhado entre réplicas, por isso recebe uma fração do ritmo normal.
 */
export class LocalPaceLimiter {
  readonly #buckets = new Map<string, Bucket>()

  /**
   * Consome uma permissão de `key`, repostas continuamente até `burst`.
   *
   * @param key Chave do contador.
   * @param rate Ritmo e reserva já reduzidos para um processo.
   * @returns Permitido, ou a espera em segundos até a próxima permissão.
   * @example
   * local.consume('public_profile_ip:<hmac>', { perMinute: 6000, burst: 50 })
   */
  consume(key: string, rate: PaceRate): RateLimitDecision {
    const now = Date.now()
    const refillPerMs = rate.perMinute / MILLISECONDS_PER_MINUTE
    const bucket = this.#buckets.get(key)
    const tokens = bucket
      ? Math.min(rate.burst, bucket.tokens + (now - bucket.updatedAt) * refillPerMs)
      : rate.burst

    const allowed = tokens >= 1
    this.#store(key, { tokens: allowed ? tokens - 1 : tokens, updatedAt: now })
    if (allowed) return { allowed: true }
    return { allowed: false, retryAfterSeconds: Math.ceil((1 - tokens) / refillPerMs / 1000) }
  }

  /** Regrava no fim do Map: o primeiro item é sempre o menos recente. */
  #store(key: string, bucket: Bucket): void {
    this.#buckets.delete(key)
    if (this.#buckets.size >= MAX_TRACKED_KEYS) {
      const oldest = this.#buckets.keys().next().value
      if (oldest !== undefined) this.#buckets.delete(oldest)
    }
    this.#buckets.set(key, bucket)
  }
}
