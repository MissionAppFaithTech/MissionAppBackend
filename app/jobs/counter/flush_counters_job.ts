import {
  COUNTER_SYNC_LOCK_KEY,
  COUNTER_SYNC_LOCK_TTL_SECONDS,
  COUNTER_TARGETS,
} from '#constants/counter'
import cache from '#services/shared/cache/cache'
import { applyCounterDeltas } from '#services/shared/counter/apply_counter_deltas'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import type { CounterTargetName } from '#types/services/shared/counter_buffer'
import db from '@adonisjs/lucid/services/db'

/**
 * Aplica no PostgreSQL os deltas acumulados no Dragonfly (ADR-0044).
 *
 * Para cada contador: drena o hash pendente para o de processamento (atômico —
 * incrementos novos caem num hash novo), aplica tudo numa transação com
 * `UPDATE … FROM (VALUES …)` em lotes e só então apaga o processamento.
 *
 * Entrega "pelo menos uma vez": se o processo cair entre o commit e a limpeza,
 * o próximo flush reaplica aquele lote; a reconciliação diária corrige.
 *
 * @returns Quantidade de entidades atualizadas, ou 0 se outro flush/reconciliação segura o lock.
 * @example
 * const updated = await flushCounters()
 */
export async function flushCounters(): Promise<number> {
  const token = await cache.acquireLock(COUNTER_SYNC_LOCK_KEY, COUNTER_SYNC_LOCK_TTL_SECONDS)
  if (!token) {
    return 0
  }

  const buffer = new CounterBufferService()
  let updated = 0

  try {
    for (const target of Object.keys(COUNTER_TARGETS) as CounterTargetName[]) {
      updated += await flushTarget(buffer, target)
    }
  } finally {
    await cache.releaseLock(COUNTER_SYNC_LOCK_KEY, token)
  }

  return updated
}

async function flushTarget(buffer: CounterBufferService, target: CounterTargetName) {
  const entries = await buffer.drain(target)
  if (entries.length === 0) {
    await buffer.clearProcessing(target)
    return 0
  }

  const deltas = entries.map(([id, delta]) => ({ target, id, delta }))
  const updated = await db.transaction((trx) => applyCounterDeltas(deltas, trx))

  await buffer.clearProcessing(target)

  return updated
}
