import type { MemoryLevel } from '#types/services/shared/memory_guard'

/**
 * Ocupação do Dragonfly a partir da qual cada nível vale (ADR-0050), do maior para o menor.
 * O nível é o da instância mais cheia.
 */
export const MEMORY_LEVELS = [
  { level: 'paused', from: 0.9 },
  { level: 'slow', from: 0.85 },
  { level: 'postpone', from: 0.8 },
  { level: 'warning', from: 0.7 },
  { level: 'normal', from: 0 },
] as const satisfies { level: MemoryLevel; from: number }[]

/** Intervalo entre duas medidas. */
export const MEMORY_CHECK_INTERVAL_MS = 5_000

/** Jobs adiados devolvidos à fila por vez, para não encher a memória de novo. */
export const POSTPONED_JOBS_BATCH_SIZE = 200

/** Aprovações mais antigas que isto já estão na busca. */
export const POSTPONED_APPROVAL_DAYS = 7

/** As restrições só terminam depois deste tempo seguido abaixo desta ocupação. */
export const MEMORY_RELEASE = { below: 0.75, afterMs: 5 * 60_000 } as const
