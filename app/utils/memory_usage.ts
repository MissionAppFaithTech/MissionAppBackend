import type { MemoryUsage } from '#types/services/shared/memory_guard'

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
  const valueOf = (field: string) => {
    const value = new RegExp(`^${field}:(\\d+)\\r?$`, 'm').exec(info)?.[1]
    if (value === undefined) throw new Error(`INFO memory sem ${field}`)
    return Number(value)
  }
  return { used: valueOf('used_memory'), max: valueOf('maxmemory') }
}
