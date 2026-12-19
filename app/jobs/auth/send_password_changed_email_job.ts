import env from '#start/env'
import type { PasswordChangedPayload } from '#types/events/auth/password_changed'
import mail from '@adonisjs/mail/services/main'

/**
 * Envia o aviso de segurança de troca de senha (RF 15.4) — chamado pelo
 * worker ao processar um job da fila, nunca diretamente do request HTTP.
 *
 * @param payload Nome e email do titular, capturados no momento da troca.
 * @returns Nada — efeito colateral (envio do email via `@adonisjs/mail`).
 * @example
 * await sendPasswordChangedEmail(job.data)
 */
export async function sendPasswordChangedEmail(payload: PasswordChangedPayload): Promise<void> {
  const forgotPasswordUrl = new URL('/forgot-password', env.get('FRONTEND_URL')).href

  await mail.send((message) => {
    message
      .to(payload.email)
      .subject('Sua senha foi alterada')
      .htmlView('emails/auth/password_changed', { ...payload, forgotPasswordUrl })
  })
}
