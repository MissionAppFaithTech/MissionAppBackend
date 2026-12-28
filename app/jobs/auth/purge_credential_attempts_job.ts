import { CREDENTIAL_ATTEMPT_RETENTION_HOURS } from '#constants/credential_attempt'
import AuthLoginAttempt from '#models/auth_login_attempt'
import AuthReauthAttempt from '#models/auth_reauth_attempt'
import { DateTime } from 'luxon'

/**
 * Remove as tentativas de login e de confirmação de senha que já saíram de
 * qualquer janela de contagem. O histórico de logins fica em `authentication_audits`.
 *
 * @returns Quantos registros saíram.
 * @example
 * const purged = await purgeCredentialAttempts()
 */
export async function purgeCredentialAttempts(): Promise<number> {
  const cutoff = DateTime.now().minus({ hours: CREDENTIAL_ATTEMPT_RETENTION_HOURS }).toSQL()
  let purged = 0
  for (const model of [AuthLoginAttempt, AuthReauthAttempt]) {
    const deleted = await model.query().where('createdAt', '<', cutoff).delete()
    purged += deleted[0] ?? 0
  }
  return purged
}
