import { sessionEngine } from '#services/auth/session/session_engine'
import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import { MemoryGuard } from '#services/shared/memory_guard'
import app from '@adonisjs/core/services/app'

/**
 * Memória dos dois Dragonfly, vista por este processo. Só o servidor HTTP a mede
 * (`SessionProvider`); nos demais processos o nível fica em `normal`.
 */
export const dragonflyMemory = new MemoryGuard({
  main: async () => {
    const cache = await app.container.make(OptionalCacheClient)
    return cache.memoryUsage()
  },
  sessionWriter: async () => {
    const { writer } = await sessionEngine()
    return writer.memoryUsage()
  },
})
