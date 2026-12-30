import {
  COUNTER_PENDING_KEY_PREFIX,
  COUNTER_PROCESSING_KEY_PREFIX,
  COUNTER_TARGETS,
} from '#constants/counter'
import cache from '#services/shared/cache/cache'
import type { CacheClient } from '#services/shared/cache/cache_client'
import optionalCache from '#services/shared/cache/optional_cache'
import { applyCounterDeltas } from '#services/shared/counter/apply_counter_deltas'
import type {
  CounterDelta,
  CounterOverlay,
  CounterTargetName,
  RecordDeltas,
} from '#types/services/shared/counter_buffer'
import { settleAll } from '#utils/settle_all'
import logger from '@adonisjs/core/services/logger'

/**
 * Buffer dos contadores desnormalizados no Dragonfly (ADR-0044). Único ponto
 * que conhece as chaves: os services gravam deltas aqui em vez de fazer
 * `UPDATE` na linha do contador (que viraria linha quente num perfil popular),
 * e o job de flush aplica os deltas no PostgreSQL em lote.
 *
 * Cada alvo tem um hash "pendente" (recebe incrementos) e um "em
 * processamento" (o que um flush está aplicando). O valor real de um
 * contador é `banco + pendente + processamento`.
 */
export class CounterBufferService {
  /**
   * @param failFast Cache do que segue sem o Dragonfly: leituras para a tela e deltas de
   *   quem curte ou segue.
   */
  constructor(private readonly failFast?: CacheClient) {}

  /**
   * Acumula deltas em uma única operação Lua atômica, na conexão que espera uma
   * queda curta passar.
   *
   * @param deltas Variações a acumular (zeros são ignorados).
   * @returns Nada.
   * @example
   * await new CounterBufferService().increment([{ target: 'postLikes', id: post.id, delta: 1 }])
   */
  async increment(deltas: CounterDelta[]): Promise<void> {
    await cache.hincrbyBatch(this.#entriesOf(deltas))
  }

  /**
   * Envolve uma escrita transacional que grava deltas antes do commit:
   * mantém `t_delta < t_commit` (garantindo ausência de corrida com a
   * reconciliação — ADR-0044) e compensa atomicamente os deltas no Dragonfly
   * caso a transação falhe ou seja desfeita após gravá-los.
   *
   * Sem o Dragonfly, os deltas vão direto para o banco, na mesma transação
   * (ADR-0051): a linha do contador fica disputada, mas curtir e seguir continuam.
   *
   * @param run Callback que recebe `record(deltas, trx)` para registrar deltas na transação.
   * @returns Valor devolvido pelo callback.
   * @example
   * await counters.withCompensatedDeltas(async (record) => {
   *   await db.transaction(async (trx) => { ... await record(deltas, trx) })
   * })
   */
  async withCompensatedDeltas<T>(run: (record: RecordDeltas) => Promise<T>): Promise<T> {
    const recorded: CounterDelta[] = []

    const record: RecordDeltas = async (deltas, trx) => {
      const nonZero = deltas.filter(({ delta }) => delta !== 0)
      if (nonZero.length === 0) {
        return
      }

      try {
        await (this.failFast ?? optionalCache).hincrbyBatch(this.#entriesOf(nonZero))
        recorded.push(...nonZero)
      } catch (error) {
        // NOTE: um prazo esgotado não prova que o Dragonfly não somou; nesse caso raro o
        // delta conta duas vezes até a reconciliação diária
        logger.warn({ err: error }, 'counter buffer unavailable; writing to the database')
        await applyCounterDeltas(nonZero, trx)
      }
    }

    try {
      return await run(record)
    } catch (error) {
      if (recorded.length > 0) {
        try {
          await this.increment(recorded.map((item) => ({ ...item, delta: -item.delta })))
        } catch (compensationError) {
          logger.error(
            { err: compensationError, deltas: recorded },
            'failed to compensate counter deltas after transaction rollback'
          )
        }
      }

      throw error
    }
  }

  /**
   * Soma dos deltas ainda não aplicados no banco, para exibir o contador
   * atualizado logo após o clique. Fail-open: em erro do Dragonfly devolve na
   * hora um mapa vazio e a tela mostra o valor do banco.
   *
   * @param target Contador a consultar.
   * @param ids Ids das entidades.
   * @returns Delta pendente por id (ids sem delta ficam fora do mapa).
   * @example
   * const overlay = await buffer.pending('postLikes', posts.map((post) => post.id))
   */
  async pending(target: CounterTargetName, ids: string[]): Promise<CounterOverlay> {
    try {
      return await this.readDeltas(target, ids)
    } catch (error) {
      logger.warn({ err: error, target }, 'counter overlay unavailable; using database values')
      return new Map()
    }
  }

  /**
   * Ids que possuem qualquer campo presente no hash pendente ou em
   * processamento (mesmo com soma líquida zero em voo) — a reconciliação pula
   * esses ids, porque o `COUNT(*)` deles pode divergir enquanto o flush não
   * conclui. Sem fail-open: um erro aborta a reconciliação.
   *
   * @param target Contador a consultar.
   * @param ids Ids candidatos.
   * @returns Subconjunto de `ids` com entrada pendente ou em processamento.
   * @example
   * const dirty = await buffer.dirtyIds('userFollowers', ids)
   */
  async dirtyIds(target: CounterTargetName, ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)]
    if (unique.length === 0) {
      return new Set()
    }

    const [pending, processing] = await settleAll([
      cache.hmget(this.pendingKey(target), unique),
      cache.hmget(this.processingKey(target), unique),
    ])

    const dirty = new Set<string>()
    for (const [index, id] of unique.entries()) {
      if (pending[index] !== null || processing[index] !== null) {
        dirty.add(id)
      }
    }

    return dirty
  }

  /**
   * Move atomicamente o pendente para o hash de processamento e devolve o que
   * deve ser aplicado (inclui sobra de um flush anterior interrompido).
   *
   * @param target Contador a drenar.
   * @returns Pares `[id, delta]` com delta diferente de zero.
   * @example
   * const entries = await buffer.drain('postLikes')
   */
  async drain(target: CounterTargetName): Promise<Array<[string, number]>> {
    const entries = await cache.drainHashInto(this.pendingKey(target), this.processingKey(target))

    return entries.filter(([, delta]) => delta !== 0)
  }

  /**
   * Descarta o hash de processamento — chamado só após o commit do flush.
   *
   * @param target Contador já aplicado.
   * @returns Nada.
   * @example
   * await buffer.clearProcessing('postLikes')
   */
  async clearProcessing(target: CounterTargetName): Promise<void> {
    await cache.del(this.processingKey(target))
  }

  /**
   * Remove pendente e processamento de todos os alvos.
   *
   * WARNING: descarta deltas não aplicados — uso restrito a testes.
   *
   * @returns Nada.
   * @example
   * await new CounterBufferService().clearAll()
   */
  async clearAll(): Promise<void> {
    const targets = Object.keys(COUNTER_TARGETS) as CounterTargetName[]
    await settleAll(
      targets.flatMap((target) => [
        cache.del(this.pendingKey(target)),
        cache.del(this.processingKey(target)),
      ])
    )
  }

  private async readDeltas(target: CounterTargetName, ids: string[]): Promise<CounterOverlay> {
    const unique = [...new Set(ids)]
    if (unique.length === 0) {
      return new Map()
    }

    const reads = this.failFast ?? optionalCache
    const [pending, processing] = await settleAll([
      reads.hmget(this.pendingKey(target), unique),
      reads.hmget(this.processingKey(target), unique),
    ])

    const overlay: CounterOverlay = new Map()
    for (const [index, id] of unique.entries()) {
      const total = Number(pending[index] ?? 0) + Number(processing[index] ?? 0)
      if (total !== 0) {
        overlay.set(id, total)
      }
    }

    return overlay
  }

  #entriesOf(deltas: CounterDelta[]) {
    return deltas.map(({ target, id, delta }) => ({
      key: this.pendingKey(target),
      field: id,
      delta,
    }))
  }

  private pendingKey(target: CounterTargetName): string {
    return `${COUNTER_PENDING_KEY_PREFIX}${COUNTER_TARGETS[target].key}`
  }

  private processingKey(target: CounterTargetName): string {
    return `${COUNTER_PROCESSING_KEY_PREFIX}${COUNTER_TARGETS[target].key}`
  }
}

/**
 * Combina o contador gravado no banco com os deltas ainda no Dragonfly, sem
 * nunca devolver negativo.
 *
 * @param stored Valor persistido no PostgreSQL.
 * @param overlay Mapa de deltas pendentes.
 * @param id Id da entidade.
 * @returns Valor efetivo para exibição.
 * @example
 * const likesCount = withPendingDelta(post.likesCount, overlay, post.id)
 */
export function withPendingDelta(stored: number, overlay: CounterOverlay, id: string): number {
  return Math.max(stored + (overlay.get(id) ?? 0), 0)
}
