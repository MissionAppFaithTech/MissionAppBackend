import { COUNTER_FLUSH_BATCH_SIZE, COUNTER_TARGETS } from '#constants/counter'
import type { CounterDelta, CounterTargetName } from '#types/services/shared/counter_buffer'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : Number(a.id > b.id))

/**
 * Soma deltas nas colunas de contador do banco, em lotes, sem nunca passar de zero para
 * baixo (ADR-0044).
 *
 * @param deltas Variações, no máximo uma por contador e id.
 * @param trx Transação em que as linhas são alteradas.
 * @returns Quantidade de linhas alteradas.
 * @example
 * await db.transaction((trx) => applyCounterDeltas(deltas, trx))
 */
export async function applyCounterDeltas(
  deltas: readonly CounterDelta[],
  trx: TransactionClientContract
): Promise<number> {
  await lockRows(deltas, trx)

  let updated = 0
  for (const name of Object.keys(COUNTER_TARGETS) as CounterTargetName[]) {
    const { table, column } = COUNTER_TARGETS[name]
    const ofTarget = deltas.filter(({ target }) => target === name)

    for (let start = 0; start < ofTarget.length; start += COUNTER_FLUSH_BATCH_SIZE) {
      const batch = ofTarget.slice(start, start + COUNTER_FLUSH_BATCH_SIZE)
      const values = batch.map(() => '(?::uuid, ?::integer)').join(', ')
      const result = await trx.rawQuery(
        `UPDATE ?? AS t
         SET ?? = GREATEST(t.?? + v.delta, 0)
         FROM (VALUES ${values}) AS v(id, delta)
         WHERE t.id = v.id`,
        [table, column, column, ...batch.flatMap(({ id, delta }) => [id, delta])]
      )
      updated += result.rowCount ?? 0
    }
  }
  return updated
}

/**
 * Bloqueia as linhas sempre na mesma ordem: sem isso, duas pessoas que se seguem ao mesmo
 * tempo esperariam uma pela outra para sempre.
 */
async function lockRows(deltas: readonly CounterDelta[], trx: TransactionClientContract) {
  const tables = new Set(Object.values(COUNTER_TARGETS).map(({ table }) => table))
  for (const table of tables) {
    const ids = deltas
      .filter(({ target }) => COUNTER_TARGETS[target].table === table)
      .toSorted(byId)
      .map(({ id }) => id)
    for (let start = 0; start < ids.length; start += COUNTER_FLUSH_BATCH_SIZE) {
      await trx
        .knexQuery()
        .from(table)
        .whereIn('id', ids.slice(start, start + COUNTER_FLUSH_BATCH_SIZE))
        .orderBy('id')
        .select('id')
        .forNoKeyUpdate()
    }
  }
}
