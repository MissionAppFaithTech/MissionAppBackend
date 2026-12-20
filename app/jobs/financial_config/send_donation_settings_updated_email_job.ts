import type { DonationSettingsUpdatedPayload } from '#types/events/financial_config/donation_settings_updated'
import mail from '@adonisjs/mail/services/main'

/**
 * Envia alerta de segurança ao missionário quando sua chave PIX ou dados
 * bancários são alterados — nunca inclui os dados bancários no corpo do e-mail.
 */
export async function sendDonationSettingsUpdatedEmail(
  payload: DonationSettingsUpdatedPayload
): Promise<void> {
  const sectionsLabel = payload.changedSections
    .map((section) => (section === 'pix' ? 'Chave Pix' : 'Transferência Bancária'))
    .join(' e ')

  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Seus dados de doação foram alterados')
      .htmlView('emails/financial_config/donation_settings_updated', {
        ...payload,
        sectionsLabel,
      })
  })
}
