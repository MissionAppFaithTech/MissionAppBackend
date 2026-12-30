import { PROCESS_MEDIA_ASSET_JOB_NAME } from '#constants/media_asset'
import { POSTPONED_APPROVAL_DAYS, POSTPONED_JOBS_BATCH_SIZE } from '#constants/memory_guard'
import { MISSIONARY_INDEXING_JOB_NAME } from '#constants/missionary_search'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import MediaAsset from '#models/media_asset'
import User from '#models/user'
import { mediaProcessingQueue } from '#queues/media_processing_queue'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { dragonflyMemory } from '#services/shared/dragonfly_memory'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'

/**
 * `jobId` fixo: duas réplicas que percebem a volta juntas criam um job só. Um job que
 * falhou não fica guardado, ou impediria a próxima retomada do mesmo trabalho.
 */
const optionsFor = (id: string) => ({ jobId: `resume-${id}`, removeOnFail: true })

/**
 * Devolve à fila as fotos e as inclusões na busca adiadas enquanto faltava memória no
 * Dragonfly (ADR-0050). O que falta está no PostgreSQL, então nada se perde se o processo
 * ou o Dragonfly reiniciar. Os jobs podem se repetir sem efeito.
 */
export class PostponedJobsService {
  /** Começa em `true`: o processo anterior pode ter parado antes de retomar. */
  #pending = true

  /**
   * Enfileira em lotes, e para se a memória subir de novo: a próxima retomada continua.
   *
   * @returns Nada; falha se o banco ou o Dragonfly não responderem.
   * @example
   * await new PostponedJobsService().resume()
   */
  async resume(): Promise<void> {
    await this.#inBatches(
      (after) =>
        MediaAsset.query()
          .select('id')
          .where('status', MediaAssetStatus.PROCESSING)
          .if(after, (query) => query.where('id', '>', after!))
          .orderBy('id')
          .limit(POSTPONED_JOBS_BATCH_SIZE),
      (assets) =>
        mediaProcessingQueue.addBulk(
          assets.map(({ id }) => ({
            name: PROCESS_MEDIA_ASSET_JOB_NAME,
            data: { mediaAssetId: id },
            opts: optionsFor(id),
          }))
        )
    )

    const since = DateTime.now().minus({ days: POSTPONED_APPROVAL_DAYS }).toSQL()
    await this.#inBatches(
      (after) =>
        User.query()
          .select('id', 'fullName')
          .whereExists((query) =>
            query
              .from('user_action_audits as audits')
              .whereColumn('audits.target_id', 'users.id')
              .where('audits.action_type', SystemAction.MEMBERSHIP_APPROVED)
              .where('audits.created_at', '>=', since)
          )
          .if(after, (query) => query.where('id', '>', after!))
          .orderBy('id')
          .limit(POSTPONED_JOBS_BATCH_SIZE),
      (users) =>
        searchIndexingQueue.addBulk(
          users.map(({ id, fullName }) => ({
            name: MISSIONARY_INDEXING_JOB_NAME,
            data: { id, fullName },
            opts: optionsFor(id),
          }))
        )
    )
  }

  /**
   * Chamado a cada medida da memória: retoma uma vez ao subir e uma a cada volta. Se
   * falhar, a próxima chamada tenta de novo.
   */
  async follow(): Promise<void> {
    if (dragonflyMemory.postponing) {
      this.#pending = true
      return
    }
    if (!this.#pending) return

    this.#pending = false
    try {
      await this.resume()
      if (dragonflyMemory.postponing) this.#pending = true
    } catch (error) {
      this.#pending = true
      logger.warn({ err: error, event: 'postponed_jobs_not_resumed' }, 'postponed jobs not resumed')
    }
  }

  async #inBatches<Row extends { id: string }>(
    next: (after?: string) => PromiseLike<Row[]>,
    enqueue: (rows: Row[]) => Promise<unknown>
  ): Promise<void> {
    let after: string | undefined
    while (!dragonflyMemory.postponing) {
      const rows = await next(after)
      if (rows.length > 0) await enqueue(rows)
      if (rows.length < POSTPONED_JOBS_BATCH_SIZE) return
      after = rows.at(-1)!.id
    }
  }
}
