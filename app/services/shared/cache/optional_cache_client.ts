import { CacheClient } from '#services/shared/cache/cache_client'
import type { Redis } from 'ioredis'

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

  /** Fecha a conexão sem falhar quando o Dragonfly já está fora do ar. */
  override async quit(): Promise<void> {
    // NOTE: sem fila offline, `quit` numa conexão que não está pronta é recusado
    if (this.#connection.status === 'ready') await super.quit()
    else this.#connection.disconnect()
  }
}
