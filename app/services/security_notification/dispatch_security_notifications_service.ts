import {
  SECURITY_NOTIFICATION_BATCH_SIZE,
  SECURITY_NOTIFICATION_EMAIL_JOB_NAME,
  SECURITY_NOTIFICATION_MAX_ATTEMPTS,
  SECURITY_NOTIFICATION_RESERVATION_SECONDS,
} from '#constants/security_notification'
import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import { enqueueEmailJob } from '#queues/email_queue'
import db from '@adonisjs/lucid/services/db'

type ReservedNotification = { id: string; attempts: number }

/**
 * Leva à fila de e-mail os avisos que já podem ser enviados (ADR-0048). Vários
 * processos podem rodar ao mesmo tempo: cada aviso é reservado por um só, e uma
 * reserva vencida volta a ser elegível, mesmo que a fila tenha se perdido.
 */
export class DispatchSecurityNotificationsService {
  /**
   * @returns Ids enfileirados nesta rodada.
   * @example
   * const ids = await new DispatchSecurityNotificationsService().execute()
   */
  async execute(): Promise<string[]> {
    await this.cancelExpired()
    await this.failAbandoned()

    const reserved = await this.reserveDue()
    for (const { id, attempts } of reserved) {
      const attempt = attempts + 1
      await enqueueEmailJob(
        SECURITY_NOTIFICATION_EMAIL_JOB_NAME,
        { notificationId: id, attempt },
        // NOTE: as repetições são da tabela, não do BullMQ; o jobId evita um segundo
        // job da mesma tentativa enquanto o primeiro ainda está na fila
        { jobId: `${id}-${attempt}`, attempts: 1 }
      )
    }

    return reserved.map(({ id }) => id)
  }

  private async cancelExpired(): Promise<void> {
    await db.rawQuery(
      `UPDATE security_notifications
          SET status = ?, payload = NULL, reserved_until = NULL, finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE status = ? AND expires_at <= clock_timestamp()`,
      [SecurityNotificationStatus.CANCELLED, SecurityNotificationStatus.PENDING]
    )
  }

  /** O processo morreu durante a última tentativa: não há outra a fazer. */
  private async failAbandoned(): Promise<void> {
    await db.rawQuery(
      `UPDATE security_notifications
          SET status = ?, reserved_until = NULL, finished_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE status = ? AND attempts >= ? AND reserved_until <= clock_timestamp()`,
      [
        SecurityNotificationStatus.FAILED,
        SecurityNotificationStatus.PENDING,
        SECURITY_NOTIFICATION_MAX_ATTEMPTS,
      ]
    )
  }

  private async reserveDue(): Promise<ReservedNotification[]> {
    const { rows } = await db.rawQuery<{ rows: ReservedNotification[] }>(
      `UPDATE security_notifications
          SET reserved_until = clock_timestamp() + make_interval(secs => ?), updated_at = clock_timestamp()
        WHERE id IN (
          SELECT id FROM security_notifications
           WHERE status = ? AND attempts < ? AND next_attempt_at <= clock_timestamp()
             AND (reserved_until IS NULL OR reserved_until <= clock_timestamp())
           ORDER BY next_attempt_at, id
           LIMIT ?
             FOR UPDATE SKIP LOCKED
        )
      RETURNING id, attempts`,
      [
        SECURITY_NOTIFICATION_RESERVATION_SECONDS,
        SecurityNotificationStatus.PENDING,
        SECURITY_NOTIFICATION_MAX_ATTEMPTS,
        SECURITY_NOTIFICATION_BATCH_SIZE,
      ]
    )
    return rows
  }
}
