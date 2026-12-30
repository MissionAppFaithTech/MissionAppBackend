import type { COUNTER_TARGETS } from '#constants/counter'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export type CounterTargetName = keyof typeof COUNTER_TARGETS

export type CounterDelta = {
  target: CounterTargetName
  id: string
  delta: number
}

/** Registra os deltas de uma mudança, dentro da transação que a grava. */
export type RecordDeltas = (deltas: CounterDelta[], trx: TransactionClientContract) => Promise<void>

/** Deltas ainda não aplicados no banco, indexados pelo id da entidade. */
export type CounterOverlay = Map<string, number>
