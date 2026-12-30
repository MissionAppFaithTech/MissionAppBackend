import type { DragonflyVitals } from '#types/services/shared/service_monitor'
import { infoNumber } from '#utils/dragonfly_info'
import type { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'

const PROBE_TTL_SECONDS = 10

/**
 * Confere um Dragonfly gravando e lendo de verdade: cheio ou travado, ele ainda poderia
 * responder a `PING`.
 *
 * @param redis Conexão que falha rápido.
 * @returns O que ele conta sobre si.
 * @throws {Error} Ele não responde a tempo, ou não devolve o que foi gravado.
 * @example
 * const { uptimeSeconds } = await readDragonflyVitals(redis)
 */
export async function readDragonflyVitals(redis: Redis): Promise<DragonflyVitals> {
  const key = `health:probe:${randomUUID()}`
  await redis.set(key, '1', 'EX', PROBE_TTL_SECONDS)
  if ((await redis.getdel(key)) !== '1') throw new Error('gravação perdida')

  const info = await redis.info()
  return {
    uptimeSeconds: infoNumber(info, 'uptime_in_seconds'),
    usedMemory: infoNumber(info, 'used_memory'),
    maxMemory: infoNumber(info, 'maxmemory'),
    evictedKeys: infoNumber(info, 'evicted_keys'),
    refusedWrites: infoNumber(info, 'oom_rejections'),
    connections: infoNumber(info, 'connected_clients'),
  }
}
