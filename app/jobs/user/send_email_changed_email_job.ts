import type { EmailChangedPayload } from '#types/events/user/email_changed'
import mail from '@adonisjs/mail/services/main'

/**
 * Envia ao endereço anterior o aviso de que o e-mail de login mudou —
 * chamado pelo worker ao processar um job da fila, nunca diretamente do
 * request HTTP.
 *
 * @param payload Nome, endereço anterior e novo endereço já mascarado.
 * @returns Nada — efeito colateral (envio do email via `@adonisjs/mail`).
 * @example
 * await sendEmailChangedEmail(job.data)
 */
export async function sendEmailChangedEmail(payload: EmailChangedPayload): Promise<void> {
  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Seu e-mail de acesso foi alterado')
      .htmlView('emails/user/email_changed', payload)
  })
}
