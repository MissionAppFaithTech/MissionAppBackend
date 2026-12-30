import { SESSION_PURGE_BATCH } from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { accessTokenConfig } from '#services/auth/session/session_config'
import db from '@adonisjs/lucid/services/db'

const FIRST_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Encerra no banco as sessões de uma época do escritor que saiu de uso (ADR-0051). Elas
 * já são recusadas desde a troca de `REFRESH_WRITER_EPOCH`; isto só deixa o registro
 * verdadeiro e libera a limpeza diária.
 */
export class EndSessionEpochService {
  /**
   * Em lotes curtos, para não segurar as linhas de quem está saindo. Pode ser repetido.
   *
   * @param epoch Época antiga.
   * @returns Quantas sessões foram encerradas; `null` se a época ainda está em uso.
   * @example
   * const ended = await new EndSessionEpochService().execute('prod-1')
   */
  async execute(epoch: string): Promise<number | null> {
    if (epoch === accessTokenConfig().writerEpoch) return null

    let ended = 0
    let lastId = FIRST_ID
    for (;;) {
      const { rows } = await db.rawQuery<{ rows: { id: string }[] }>(
        `UPDATE auth_sessions
            SET revoked_at = clock_timestamp(), revocation_reason = :reason
          WHERE id IN (
            SELECT id FROM auth_sessions
             WHERE writer_epoch = :epoch AND revoked_at IS NULL AND id > :lastId
             ORDER BY id LIMIT :batch FOR UPDATE)
          RETURNING id`,
        {
          reason: SessionRevocationReason.EPOCH_ENDED,
          epoch,
          lastId,
          batch: SESSION_PURGE_BATCH,
        }
      )
      ended += rows.length
      if (rows.length < SESSION_PURGE_BATCH) return ended
      lastId = rows
        .map(({ id }) => id)
        .toSorted()
        .at(-1)!
    }
  }
}
