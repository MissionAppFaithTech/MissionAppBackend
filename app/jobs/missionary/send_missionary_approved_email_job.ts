import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import env from '#start/env'
import type { SecurityNotificationData } from '#types/services/security_notification/security_notification'
import mail from '@adonisjs/mail/services/main'

/**
 * Avisa o missionário de que o cadastro foi aprovado (RF 1.3) — chamado por
 * `deliverSecurityNotification`, nunca diretamente do request HTTP.
 *
 * @param payload Nome e e-mail do titular, como estavam na aprovação.
 * @returns Nada — efeito colateral (envio do email via `@adonisjs/mail`).
 * @example
 * await sendMissionaryApprovedEmail(data)
 */
export async function sendMissionaryApprovedEmail(
  payload: SecurityNotificationData[SecurityNotificationType.MISSIONARY_APPROVED]
): Promise<void> {
  const loginUrl = new URL('/login', env.get('FRONTEND_URL')).href

  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Seu cadastro foi aprovado')
      .htmlView('emails/missionary/registration_approved', { ...payload, loginUrl })
  })
}
