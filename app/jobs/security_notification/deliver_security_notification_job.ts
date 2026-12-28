import {
  SECURITY_NOTIFICATION_MAX_ATTEMPTS,
  SECURITY_NOTIFICATION_RESERVATION_SECONDS,
  SECURITY_NOTIFICATION_RETRY_JITTER,
  SECURITY_NOTIFICATION_RETRY_MINUTES,
} from '#constants/security_notification'
import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { sendPasswordChangedEmail } from '#jobs/auth/send_password_changed_email_job'
import { sendPasswordResetEmail } from '#jobs/auth/send_password_reset_email_job'
import { sendDonationSettingsUpdatedEmail } from '#jobs/financial_config/send_donation_settings_updated_email_job'
import { sendMissionaryApprovedEmail } from '#jobs/missionary/send_missionary_approved_email_job'
import { sendEmailChangedEmail } from '#jobs/user/send_email_changed_email_job'
import SecurityNotification from '#models/security_notification'
import { openSecurityNotification } from '#services/security_notification/security_notifications_service'
import type {
  SecurityNotificationData,
  SecurityNotificationJobPayload,
} from '#types/services/security_notification/security_notification'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'

type Senders = {
  [Type in SecurityNotificationType]: (data: SecurityNotificationData[Type]) => Promise<void>
}

const SENDERS: Senders = {
  [SecurityNotificationType.PASSWORD_CHANGED]: sendPasswordChangedEmail,
  [SecurityNotificationType.EMAIL_CHANGED]: sendEmailChangedEmail,
  [SecurityNotificationType.DONATION_SETTINGS_UPDATED]: sendDonationSettingsUpdatedEmail,
  [SecurityNotificationType.PASSWORD_RESET_REQUESTED]: sendPasswordResetEmail,
  [SecurityNotificationType.MISSIONARY_APPROVED]: sendMissionaryApprovedEmail,
}

async function send<Type extends SecurityNotificationType>(
  eventType: Type,
  notification: SecurityNotification
): Promise<void> {
  await SENDERS[eventType](await openSecurityNotification<Type>(notification))
}

/**
 * Assume a tentativa. Só um processo consegue: a contagem muda junto, e um job
 * repetido da mesma tentativa não encontra mais a linha.
 */
async function claim({ notificationId, attempt }: SecurityNotificationJobPayload) {
  const [claimed] = await SecurityNotification.query()
    .where('id', notificationId)
    .where('status', SecurityNotificationStatus.PENDING)
    .where('attempts', attempt - 1)
    .update({
      attempts: attempt,
      reservedUntil: DateTime.now()
        .plus({ seconds: SECURITY_NOTIFICATION_RESERVATION_SECONDS })
        .toSQL(),
    })
  return claimed ? SecurityNotification.find(notificationId) : null
}

/** Encerra o aviso, se ninguém o encerrou antes (ex.: link substituído durante o envio). */
async function finish(
  id: string,
  status: SecurityNotificationStatus.SENT | SecurityNotificationStatus.CANCELLED
) {
  const now = DateTime.now().toSQL()
  await SecurityNotification.query()
    .where('id', id)
    .where('status', SecurityNotificationStatus.PENDING)
    .update({ status, payload: null, reservedUntil: null, finishedAt: now, updatedAt: now })
}

async function scheduleRetry(id: string, attempt: number) {
  const now = DateTime.now()
  const minutes = SECURITY_NOTIFICATION_RETRY_MINUTES[attempt - 1]
  const jitter = 1 + (Math.random() * 2 - 1) * SECURITY_NOTIFICATION_RETRY_JITTER

  await SecurityNotification.query()
    .where('id', id)
    .where('status', SecurityNotificationStatus.PENDING)
    .update({
      reservedUntil: null,
      updatedAt: now.toSQL(),
      ...(minutes === undefined
        ? { status: SecurityNotificationStatus.FAILED, finishedAt: now.toSQL() }
        : { nextAttemptAt: now.plus({ minutes: minutes * jitter }).toSQL() }),
    })
}

/**
 * Envia um aviso de segurança — chamado pelo worker da fila de e-mail. Falhas não
 * são relançadas: a tabela decide quando tentar de novo (ADR-0048).
 *
 * @param payload Id do aviso e número da tentativa.
 * @returns Nada; o resultado fica na linha do aviso.
 * @example
 * await deliverSecurityNotification({ notificationId, attempt: 1 })
 */
export async function deliverSecurityNotification(
  payload: SecurityNotificationJobPayload
): Promise<void> {
  const notification = await claim(payload)
  if (!notification) return

  if (notification.expiresAt && notification.expiresAt <= DateTime.now()) {
    await finish(notification.id, SecurityNotificationStatus.CANCELLED)
    return
  }

  try {
    await send(notification.eventType, notification)
  } catch (error) {
    // NOTE: só a mensagem; o erro do provedor pode trazer o destinatário
    logger.warn(
      {
        notificationId: notification.id,
        attempt: payload.attempt,
        final: payload.attempt >= SECURITY_NOTIFICATION_MAX_ATTEMPTS,
        reason: error instanceof Error ? error.message : 'unknown',
      },
      'security notification not sent'
    )
    await scheduleRetry(notification.id, payload.attempt)
    return
  }

  await finish(notification.id, SecurityNotificationStatus.SENT)
}
