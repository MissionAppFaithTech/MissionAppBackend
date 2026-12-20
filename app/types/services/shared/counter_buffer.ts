import type { COUNTER_TARGETS } from '#constants/counter'

export type CounterTargetName = keyof typeof COUNTER_TARGETS

export type CounterDelta = {
  target: CounterTargetName
  id: string
  delta: number
}

/** Deltas ainda não aplicados no banco, indexados pelo id da entidade. */
export type CounterOverlay = Map<string, number>
