import { RESET_TOKEN_BYTES, RESET_TOKEN_TTL_MINUTES } from '#constants/password_reset'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import InvalidPasswordResetTokenException from '#exceptions/auth/invalid_password_reset_token_exception'
import User from '#models/user'
import type { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import type { RefreshTokenService } from '#services/auth/refresh_token_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import env from '#start/env'
import { settleAll } from '#utils/settle_all'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { createHash, randomBytes } from 'node:crypto'

/**
 * Fluxo de "esqueci minha senha": gera um token opaco de uso único, envia
 * por email, e troca a senha mediante apresentação do token dentro da
 * validade.
 */
export class PasswordResetService {
  #hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex')
  }

  /**
   * Gera um token de redefinição e envia por email, se o login corresponder
   * a um usuário existente. Idempotente e silencioso quando não corresponde
   * — nunca revela se um email está cadastrado (evita user enumeration).
   *
   * @param login Email informado pelo usuário no formulário de "esqueci minha senha".
   * @returns Nada — efeito colateral (token e aviso gravados juntos; o envio é
   *          assíncrono, ver `SecurityNotificationsService`).
   * @example
   * await service.requestReset(validated.login)
   */
  async requestReset(login: string): Promise<void> {
    const user = await User.findByEmail(login)
    // NOTE: conta desativada não entra nem com a senha nova; responde igual a
    // e-mail inexistente para não revelar o estado da conta
    if (!user || user.deletedAt) return

    const raw = randomBytes(RESET_TOKEN_BYTES).toString('hex')
    const expiresAt = DateTime.now().plus({ minutes: RESET_TOKEN_TTL_MINUTES })
    const resetUrl = new URL('/reset-password', env.get('FRONTEND_URL'))
    resetUrl.searchParams.set('token', raw)

    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      user.recoveryPasswordToken = this.#hashToken(raw)
      user.recoveryPasswordTokenExpiresAt = expiresAt
      await user.save()

      const notifications = new SecurityNotificationsService()
      // O link anterior deixou de valer: um envio atrasado dele só confundiria
      await notifications.cancelPending(
        user.id,
        SecurityNotificationType.PASSWORD_RESET_REQUESTED,
        trx
      )
      await notifications.record(
        SecurityNotificationType.PASSWORD_RESET_REQUESTED,
        {
          userId: user.id,
          expiresAt,
          data: {
            fullName: user.fullName,
            email: user.email,
            resetUrl: resetUrl.href,
            expiresInMinutes: RESET_TOKEN_TTL_MINUTES,
          },
        },
        trx
      )
    })
  }

  /**
   * Troca a senha mediante apresentação de um token válido e dentro da
   * validade. Revoga todas as sessões ativas e reseta o bloqueio de login
   * por força bruta — apresentar o token é prova de controle sobre o email
   * cadastrado, mesmo tratamento de "reconquista de conta" do fluxo de troca
   * de senha autenticado (ver ADR-0023).
   *
   * @param rawToken Valor bruto do token, recebido no link do email.
   * @param newPassword Nova senha em texto plano.
   * @param refreshTokenService Instância usada para revogar refresh tokens —
   *                             injetada pelo mesmo motivo de `AuthRevocationService`.
   * @param authRevocationService Instância usada para revogar todas as sessões.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns Nada — efeito colateral (troca de senha + revogação).
   * @throws {InvalidPasswordResetTokenException} Token inexistente ou expirado.
   * @example
   * await service.resetPassword(token, newPassword, new RefreshTokenService(), new AuthRevocationService())
   */
  async resetPassword(
    rawToken: string,
    newPassword: string,
    refreshTokenService: RefreshTokenService,
    authRevocationService: AuthRevocationService,
    signal?: AbortSignal
  ): Promise<void> {
    const tokenHash = this.#hashToken(rawToken)
    const user = await User.findBy('recoveryPasswordToken', tokenHash)

    if (
      !user ||
      !user.recoveryPasswordTokenExpiresAt ||
      user.recoveryPasswordTokenExpiresAt < DateTime.now()
    ) {
      throw new InvalidPasswordResetTokenException('Token de redefinição inválido ou expirado')
    }

    const prepared = await new PasswordHasherService().prepare('sensitive', newPassword, signal)
    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      user.passwordHash = prepared.asColumn()
      user.recoveryPasswordToken = null
      user.recoveryPasswordTokenExpiresAt = null
      await user.save()
      await new SecurityNotificationsService().cancelPending(
        user.id,
        SecurityNotificationType.PASSWORD_RESET_REQUESTED,
        trx
      )
    })

    const loginAttemptService = new LoginAttemptService()

    await settleAll([
      authRevocationService.revokeAllSessions(user.id, refreshTokenService),
      loginAttemptService.recordSuccess(user),
    ])
  }
}
