import { dragonflyMemory } from '#services/shared/dragonfly_memory'
import type { MemoryLevel } from '#types/services/shared/memory_guard'

/** Faz a memória do Dragonfly parecer estar neste nível. Devolve como desfazer. */
export function pretendMemory(level: MemoryLevel): () => void {
  Object.defineProperty(dragonflyMemory, 'level', { value: level, configurable: true })
  return () => void Reflect.deleteProperty(dragonflyMemory, 'level')
}
