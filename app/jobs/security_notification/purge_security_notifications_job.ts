import { SECURITY_NOTIFICATION_RETENTION_DAYS } from '#constants/security_notification'
import SecurityNotification from '#models/security_notification'
import { DateTime } from 'luxon'

/**
 * Remove os avisos que passaram da retenção, inclusive os que nunca foram
 * entregues (e com eles o destinatário).
 *
 * @returns Quantos registros saíram.
 * @example
 * const purged = await purgeSecurityNotifications()
 */
export async function purgeSecurityNotifications(): Promise<number> {
  const cutoff = DateTime.now().minus({ days: SECURITY_NOTIFICATION_RETENTION_DAYS })
  const deleted = await SecurityNotification.query()
    .where('createdAt', '<', cutoff.toSQL())
    .delete()
  return deleted[0] ?? 0
}
