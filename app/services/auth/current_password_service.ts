import { PASSWORD_CONFIRMATION_MESSAGE } from '#constants/rate_limit'
import { REAUTH_MAX_ATTEMPTS, REAUTH_WINDOW_MINUTES } from '#constants/credential_attempt'
import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import AuthUnavailableException from '#exceptions/auth/auth_unavailable_exception'
import PasswordConfirmationLimitException from '#exceptions/auth/password_confirmation_limit_exception'
import AuthReauthAttempt from '#models/auth_reauth_attempt'
import User from '#models/user'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { fieldValidationError } from '#utils/field_validation_error'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

/**
 * Prova de que a senha atual foi conferida, válida só para a operação que a
 * pediu. Nunca sai do servidor.
 */
export type PasswordProof = { readonly userId: string; readonly passwordHash: string }

type Reservation = { attemptId: string; passwordHash: string }

function wrongPassword() {
  return fieldValidationError(
    'currentPassword',
    'current_password',
    'The current password is incorrect'
  )
}

/**
 * Confirmação da senha atual, exigida antes de uma operação sensível. É o único
 * caminho para isso: o limite de tentativas é da conta e vale para Pix, senha,
 * e-mail e encerramento juntos (ADR-0048).
 */
export class CurrentPasswordService {
  /**
   * Reserva a tentativa, confere a senha fora da transação e grava o resultado.
   * A senha errada continua contada mesmo que a operação seja desfeita.
   *
   * @param user Usuário autenticado.
   * @param plain Senha informada em `currentPassword`.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns A prova, a conferir de novo com `assertCurrent` na transação da operação.
   * @throws {errors.E_VALIDATION_ERROR} Senha incorreta (campo `currentPassword`).
   * @throws {PasswordConfirmationLimitException} Limite da conta atingido; nada foi conferido.
   * @throws {AuthBusyException} Fila de cálculo cheia ou pedido cancelado; não conta.
   * @throws {AuthUnavailableException} Sem como gravar a tentativa: a operação não segue.
   * @example
   * const proof = await new CurrentPasswordService().confirm(user, currentPassword, signal)
   */
  async confirm(user: User, plain: string, signal?: AbortSignal): Promise<PasswordProof> {
    const reservation = await this.#reserve(user.id)
    if (reservation instanceof PasswordConfirmationLimitException) throw reservation

    let valid: boolean
    try {
      valid = await new PasswordHasherService().matches(
        'sensitive',
        reservation.passwordHash,
        plain,
        signal
      )
    } catch (error) {
      await this.#finish(reservation, CredentialAttemptStatus.CANCELLED)
      throw error
    }

    await this.#finish(
      reservation,
      valid ? CredentialAttemptStatus.SUCCEEDED : CredentialAttemptStatus.FAILED
    )
    if (!valid) throw wrongPassword()

    return { userId: user.id, passwordHash: reservation.passwordHash }
  }

  /**
   * Recusa a operação se a senha mudou depois de conferida.
   *
   * @param proof Devolvida por `confirm`.
   * @param locked A conta, com a linha travada pela transação da operação.
   * @returns Nada.
   * @throws {errors.E_VALIDATION_ERROR} A senha conferida não é mais a da conta.
   * @example
   * CurrentPasswordService.assertCurrent(proof, lockedUser)
   */
  static assertCurrent(proof: PasswordProof, locked: User): void {
    if (proof.userId !== locked.id || proof.passwordHash !== locked.passwordHash) {
      throw wrongPassword()
    }
  }

  async #reserve(userId: string): Promise<Reservation | PasswordConfirmationLimitException> {
    return this.#persist(() =>
      db.transaction(async (trx) => {
        // A linha travada serializa as reservas da conta, em qualquer rota ou réplica
        const user = await User.query({ client: trx }).where('id', userId).forUpdate().firstOrFail()
        const now = DateTime.now()
        const counted = await AuthReauthAttempt.query({ client: trx })
          .where('userId', userId)
          .whereIn('status', [CredentialAttemptStatus.PENDING, CredentialAttemptStatus.FAILED])
          .where('createdAt', '>', now.minus({ minutes: REAUTH_WINDOW_MINUTES }).toSQL())
          .orderBy('createdAt', 'desc')
          .limit(REAUTH_MAX_ATTEMPTS)

        if (counted.length >= REAUTH_MAX_ATTEMPTS) {
          const freesAt = counted.at(-1)!.createdAt.plus({ minutes: REAUTH_WINDOW_MINUTES })
          const seconds = Math.max(1, Math.ceil(freesAt.diff(now, 'seconds').seconds))
          return new PasswordConfirmationLimitException(PASSWORD_CONFIRMATION_MESSAGE, seconds)
        }

        const attempt = await AuthReauthAttempt.create(
          { userId, status: CredentialAttemptStatus.PENDING },
          { client: trx }
        )
        return { attemptId: attempt.id, passwordHash: user.passwordHash }
      })
    )
  }

  async #finish(reservation: Reservation, status: CredentialAttemptStatus): Promise<void> {
    await this.#persist(() =>
      AuthReauthAttempt.query()
        .where('id', reservation.attemptId)
        .update({ status, finishedAt: DateTime.now().toSQL() })
    )
  }

  /** Sem gravar a tentativa, o limite não vale: a operação para aqui. */
  async #persist<Result>(write: () => Promise<Result>): Promise<Result> {
    try {
      return await write()
    } catch (error) {
      logger.error({ err: error }, 'password confirmation attempt not recorded')
      throw new AuthUnavailableException()
    }
  }
}
