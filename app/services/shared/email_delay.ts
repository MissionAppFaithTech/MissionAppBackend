import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import db from '@adonisjs/lucid/services/db'

/** Há quantos segundos espera o e-mail de segurança mais atrasado; 0 sem atraso. */
export async function securityEmailDelaySeconds(): Promise<number> {
  const { rows } = await db.rawQuery<{ rows: { seconds: number }[] }>(
    `SELECT COALESCE(EXTRACT(EPOCH FROM clock_timestamp() - MIN(next_attempt_at)), 0)::integer
              AS seconds
       FROM security_notifications
      WHERE status = ? AND next_attempt_at <= clock_timestamp()`,
    [SecurityNotificationStatus.PENDING]
  )
  return rows[0].seconds
}
