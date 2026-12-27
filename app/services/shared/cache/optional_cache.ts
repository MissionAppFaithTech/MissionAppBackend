import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import app from '@adonisjs/core/services/app'

let optionalCache: OptionalCacheClient

/**
 * Instância singleton de `OptionalCacheClient`, resolvida após o boot como
 * `#services/shared/cache/cache`. Quem usa precisa tratar o erro e seguir sem o
 * cache.
 */
await app.booted(async () => {
  optionalCache = await app.container.make(OptionalCacheClient)
})

export { optionalCache as default }
