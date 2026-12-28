import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import type { SecurityNotificationData } from '#types/services/security_notification/security_notification'
import mail from '@adonisjs/mail/services/main'

/**
 * Envia ao endereço anterior o aviso de que o e-mail de login mudou —
 * chamado por `deliverSecurityNotification`, nunca diretamente do request HTTP.
 *
 * @param payload Nome, endereço anterior e novo endereço já mascarado.
 * @returns Nada — efeito colateral (envio do email via `@adonisjs/mail`).
 * @example
 * await sendEmailChangedEmail(data)
 */
export async function sendEmailChangedEmail(
  payload: SecurityNotificationData[SecurityNotificationType.EMAIL_CHANGED]
): Promise<void> {
  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Seu e-mail de acesso foi alterado')
      .htmlView('emails/user/email_changed', payload)
  })
}
