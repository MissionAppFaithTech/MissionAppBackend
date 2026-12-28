import type { IdentityChangeContext } from '#types/services/auth/identity_change'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { IdentityChangeService } from '#services/auth/identity_change_service'
import { RESET_TOKEN_BYTES, RESET_TOKEN_TTL_MINUTES } from '#constants/password_reset'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import InvalidPasswordResetTokenException from '#exceptions/auth/invalid_password_reset_token_exception'
import User from '#models/user'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import env from '#start/env'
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
   * validade. Encerra todas as sessões e zera as tentativas de login: o token
   * prova o controle sobre o e-mail cadastrado (ver ADR-0023). O token é lido e
   * consumido com a conta travada, então dois usos simultâneos dão um só sucesso.
   *
   * @param rawToken Valor bruto do token, recebido no link do email.
   * @param newPassword Nova senha em texto plano.
   * @param context IP de origem e cancelamento.
   * @returns Nada — efeito colateral (troca de senha + revogação).
   * @throws {InvalidPasswordResetTokenException} Token inexistente, expirado ou já usado.
   * @throws {AuthBusyException} Fila de senhas cheia; o token continua valendo.
   * @example
   * await service.resetPassword(token, newPassword, { ipAddress, signal })
   */
  async resetPassword(
    rawToken: string,
    newPassword: string,
    context: IdentityChangeContext
  ): Promise<void> {
    const tokenHash = this.#hashToken(rawToken)
    // Antes do cálculo: um token inválido não gasta a fila de senhas
    this.#assertUsable(await User.findBy('recoveryPasswordToken', tokenHash), tokenHash)
    const prepared = await new PasswordHasherService().prepare(
      'sensitive',
      newPassword,
      context.signal
    )

    const identity = new IdentityChangeService()
    await db.transaction(async (trx) => {
      const locked = await User.query({ client: trx })
        .where('recoveryPasswordToken', tokenHash)
        .forUpdate()
        .first()
      const user = this.#assertUsable(locked, tokenHash)

      user.passwordHash = prepared.asColumn()
      user.loginAttempts = 0
      await identity.audit(SystemAction.PASSWORD_RESET, user, context.ipAddress, trx)
      await identity.endAccess(user, trx)
    })
  }

  #assertUsable(user: User | null, tokenHash: string): User {
    if (
      !user ||
      user.deletedAt ||
      user.recoveryPasswordToken !== tokenHash ||
      !user.recoveryPasswordTokenExpiresAt ||
      user.recoveryPasswordTokenExpiresAt < DateTime.now()
    ) {
      throw new InvalidPasswordResetTokenException('Token de redefinição inválido ou expirado')
    }
    return user
  }
}
