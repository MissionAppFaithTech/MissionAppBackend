import type { ApplicationService } from '@adonisjs/core/types'
import { Redis } from 'ioredis'
import { failFastConnection, redisConnection } from '#config/redis'
import { CacheClient } from '#services/shared/cache/cache_client'
import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import { closeGracefully } from '#utils/close_gracefully'
import logger from '@adonisjs/core/services/logger'

/**
 * Registra os singletons de cache, apoiados em DragonflyDB via ioredis:
 * `CacheClient`, usado pela autenticação e pelas escritas, e
 * `OptionalCacheClient`, para leituras que seguem sem o cache (ADR-0047). Ver
 * `app/services/shared/cache/cache_client.ts` para a interface exposta aos
 * consumidores.
 */
export default class CacheProvider {
  #client?: CacheClient
  #optionalClient?: OptionalCacheClient

  constructor(protected app: ApplicationService) {}

  /**
   * Registra o binding singleton de `CacheClient` no container.
   */
  register() {
    this.app.container.singleton(CacheClient, () => {
      // NOTE: o warmup do codegen registra os bindings, mas um socket aberto impede o Ace de sair.
      const lazyConnect = this.app.getMode() !== 'run'
      this.#client = new CacheClient(new Redis({ ...redisConnection, lazyConnect }))
      return this.#client
    })

    this.app.container.singleton(OptionalCacheClient, () => {
      const lazyConnect = this.app.getMode() !== 'run'
      this.#optionalClient = new OptionalCacheClient(
        new Redis({ ...failFastConnection, lazyConnect })
      )
      return this.#optionalClient
    })
  }

  /**
   * Fecha as conexões com o DragonflyDB quando a aplicação termina — sem isso o
   * socket aberto mantém o event loop vivo e comandos Ace que carregam a app
   * (ex.: `migration:run`) nunca encerram sozinhos.
   */
  async shutdown() {
    const clients = [this.#client, this.#optionalClient].filter((client) => client !== undefined)
    await closeGracefully({
      steps: [
        clients.map((client) => ({
          name: client.constructor.name,
          close: async () => client.quit(),
          abort: () => client.disconnect(),
        })),
      ],
      logger,
    })
  }
}
