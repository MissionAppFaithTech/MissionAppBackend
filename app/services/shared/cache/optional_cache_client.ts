import { CacheClient } from '#services/shared/cache/cache_client'
import { infoNumber } from '#utils/dragonfly_info'
import type { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'

const PROBE_TTL_SECONDS = 10

/**
 * `CacheClient` em conexão que falha rápido (`failFastConnection`), para leituras
 * que têm o banco como alternativa. Classe própria só para ter um binding
 * separado no container: o `CacheClient` comum insiste até o Dragonfly voltar,
 * o que a revogação de sessões exige e uma página pública não pode esperar.
 */
export class OptionalCacheClient extends CacheClient {
  readonly #connection: Redis

  constructor(redis: Redis) {
    super(redis)
    this.#connection = redis
  }

  /**
   * Grava e lê de verdade, porque um Dragonfly cheio ou travado ainda responde a `PING`.
   *
   * @returns Segundos desde que o Dragonfly iniciou.
   * @throws {Error} Ele não responde a tempo, ou não devolve o que foi gravado.
   */
  async probe(): Promise<number> {
    const key = `health:probe:${randomUUID()}`
    await this.#connection.set(key, '1', 'EX', PROBE_TTL_SECONDS)
    if ((await this.#connection.getdel(key)) !== '1') throw new Error('gravação perdida')
    return infoNumber(await this.#connection.info('server'), 'uptime_in_seconds')
  }

  /** Fecha a conexão sem falhar quando o Dragonfly já está fora do ar. */
  override async quit(): Promise<void> {
    // NOTE: sem fila offline, `quit` numa conexão que não está pronta é recusado
    if (this.#connection.status === 'ready') await super.quit()
    else this.#connection.disconnect()
  }
}
