import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import type { SecurityNotificationData } from '#types/services/security_notification/security_notification'
import mail from '@adonisjs/mail/services/main'

/**
 * Envia o email de redefinição de senha — chamado por
 * `deliverSecurityNotification`, nunca diretamente do request HTTP.
 *
 * @param payload Dados do template, capturados no momento da geração do token.
 * @returns Nada — efeito colateral (envio do email via `@adonisjs/mail`).
 * @example
 * await sendPasswordResetEmail(data)
 */
export async function sendPasswordResetEmail(
  payload: SecurityNotificationData[SecurityNotificationType.PASSWORD_RESET_REQUESTED]
): Promise<void> {
  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Redefinição de senha')
      .htmlView('emails/auth/forgot_password', payload)
  })
}
