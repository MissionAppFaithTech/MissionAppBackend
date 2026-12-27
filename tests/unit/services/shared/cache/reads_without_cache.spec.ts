import { failFastConnection } from '#config/redis'
import { OptionalCacheClient } from '#services/shared/cache/optional_cache_client'
import { PublicReadCache } from '#services/shared/cache/public_read_cache'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import { test } from '@japa/runner'
import { Redis } from 'ioredis'
import { once } from 'node:events'

/** Porta sem servidor: toda conexão é recusada. */
const CLOSED_PORT = 1
/** Folga para uma máquina ocupada; o padrão do ioredis levaria mais de 10 s. */
const FAST_MS = 1_000

/**
 * As leituras públicas seguem sem o Dragonfly (ADR-0047). "Seguem" inclui o
 * tempo: uma página que espera o cache voltar não está no ar.
 */
test.group('Leituras com o Dragonfly fora do ar', (group) => {
  let redis: Redis
  let down: OptionalCacheClient

  group.each.setup(() => {
    redis = new Redis({ ...failFastConnection, port: CLOSED_PORT })
    redis.on('error', () => {})
    down = new OptionalCacheClient(redis)
    return () => redis.disconnect()
  })

  async function timed<T>(run: () => Promise<T>) {
    const startedAt = performance.now()
    const value = await run()
    return { value, elapsed: performance.now() - startedAt }
  }

  test('a leitura pública responde na hora com o valor do banco', async ({ assert }) => {
    const cached = new PublicReadCache('tests_reads_without_cache', 30, down)

    const { value, elapsed } = await timed(() =>
      cached.remember({ id: 1 }, async () => ({ title: 'do banco' }))
    )

    assert.deepEqual(value, { title: 'do banco' })
    assert.isBelow(elapsed, FAST_MS)
  })

  test('os contadores mostram na hora o valor do banco', async ({ assert }) => {
    const counters = new CounterBufferService(down)

    const { value, elapsed } = await timed(() => counters.pending('postLikes', ['post-1']))

    assert.equal(value.size, 0)
    assert.isBelow(elapsed, FAST_MS)
  })

  test('encerrar o processo não falha nem deixa a conexão tentando', async ({ assert }) => {
    const ended = once(redis, 'end')
    await down.quit()
    await ended

    assert.equal(redis.status, 'end')
  })
})
