import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'

/** Método de doação alterado, citado no aviso. */
export type DonationChangedSection = 'pix' | 'bankTransfer'

/** Quem recebe o aviso, como estava cadastrado na hora da mudança. */
type Recipient = { fullName: string; email: string }

/**
 * Dados de cada tipo de aviso, gravados cifrados. Nunca incluem senha, chave
 * Pix ou dados bancários.
 */
export type SecurityNotificationData = {
  [SecurityNotificationType.PASSWORD_CHANGED]: Recipient
  /** O destinatário é o endereço anterior; o novo vai mascarado. */
  [SecurityNotificationType.EMAIL_CHANGED]: Recipient & { maskedNewEmail: string }
  [SecurityNotificationType.DONATION_SETTINGS_UPDATED]: Recipient & {
    changedSections: DonationChangedSection[]
    changedByAdmin: boolean
  }
  [SecurityNotificationType.PASSWORD_RESET_REQUESTED]: Recipient & {
    resetUrl: string
    expiresInMinutes: number
  }
  [SecurityNotificationType.MISSIONARY_APPROVED]: Recipient
}

/** Conteúdo do job de envio: a tentativa impede que um job repetido envie de novo. */
export type SecurityNotificationJobPayload = {
  notificationId: string
  attempt: number
}
