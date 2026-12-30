import type { MemoryUsage } from '#types/services/shared/memory_guard'
import { infoNumber } from '#utils/dragonfly_info'

/**
 * Lê a resposta de `INFO memory` do Dragonfly.
 *
 * @param info Texto da resposta.
 * @returns Memória em uso e limite, em bytes; `max` é 0 quando não há limite.
 * @throws {Error} A resposta não traz os dois valores.
 * @example
 * const { used, max } = memoryUsageOf(await redis.info('memory'))
 */
export function memoryUsageOf(info: string): MemoryUsage {
  return { used: infoNumber(info, 'used_memory'), max: infoNumber(info, 'maxmemory') }
}
