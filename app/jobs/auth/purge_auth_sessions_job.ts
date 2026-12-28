import { SESSION_PURGE_BATCH } from '#constants/auth_session'
import AuthSession from '#models/auth_session'
import { DateTime } from 'luxon'

/** Dias em que uma sessão encerrada continua no banco, para investigar um incidente. */
const REVOKED_RETENTION_DAYS = 30

/**
 * Remove, em lotes, as sessões que passaram dos 90 dias e as encerradas há mais de
 * `REVOKED_RETENTION_DAYS` dias. Nenhuma delas autoriza mais nada.
 *
 * @returns Quantas sessões saíram.
 * @example
 * const purged = await purgeAuthSessions()
 */
export async function purgeAuthSessions(): Promise<number> {
  const now = DateTime.now()
  let purged = 0
  for (;;) {
    const ended = await AuthSession.query()
      .select('id')
      .where('expiresAt', '<', now.toSQL())
      .orWhere('revokedAt', '<', now.minus({ days: REVOKED_RETENTION_DAYS }).toSQL())
      .limit(SESSION_PURGE_BATCH)
    const ids = ended.map(({ id }) => id)
    await AuthSession.query().whereIn('id', ids).delete()
    purged += ids.length
    if (ids.length < SESSION_PURGE_BATCH) return purged
  }
}
