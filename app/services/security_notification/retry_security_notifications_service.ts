import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import SecurityNotification from '#models/security_notification'
import { DateTime } from 'luxon'

/** Recomeça o envio de avisos que esgotaram as tentativas (ADR-0048). */
export class RetrySecurityNotificationsService {
  /**
   * @param id Aviso específico; sem ele, todos os que falharam.
   * @returns Quantos avisos voltaram para envio.
   * @example
   * await new RetrySecurityNotificationsService().execute()
   */
  async execute(id?: string): Promise<number> {
    const now = DateTime.now().toSQL()
    const query = SecurityNotification.query().where('status', SecurityNotificationStatus.FAILED)
    if (id) query.where('id', id)

    const updated = await query.update({
      status: SecurityNotificationStatus.PENDING,
      attempts: 0,
      nextAttemptAt: now,
      finishedAt: null,
      updatedAt: now,
    })
    return updated[0] ?? 0
  }
}
