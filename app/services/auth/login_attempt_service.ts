import { LOGIN_ATTEMPT_TTL_SECONDS } from '#constants/credential_attempt'
import {
  ACCOUNT_LOCK_BASE_SECONDS,
  ACCOUNT_LOCK_MAX_SECONDS,
  AUTH_UIDS,
  LOCK_COUNT_DECAY_DAYS,
  MAX_FAILED_LOGIN_ATTEMPTS,
} from '#constants/user'
import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import AccountLockedException from '#exceptions/auth/account_locked_exception'
import AuthLoginAttempt from '#models/auth_login_attempt'
import User from '#models/user'
import { assertAccountCanSignIn } from '#services/auth/account_access'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'

/** Login reservado: o que será conferido fora da transação. */
export type LoginReservation = { attemptId: string; userId: string; passwordHash: string }

/** Desfecho de um login, já gravado no banco. */
export type LoginOutcome<Session> =
  | { kind: 'signed_in'; user: User; session: Session }
  | { kind: 'wrong_password' }
  /** Senha certa ou conta bloqueada, mas a conta não pode entrar. */
  | { kind: 'refused'; error: unknown }
  /** A senha ou a conta mudou enquanto a senha era conferida. */
  | { kind: 'cancelled' }
  | { kind: 'expired' }

type Reserved =
  | { kind: 'reserved'; reservation: LoginReservation }
  | { kind: 'unknown_account' }
  | { kind: 'locked'; userId: string; error: AccountLockedException }

/**
 * Login em três passos (ADR-0048): reservar a tentativa com a conta travada,
 * conferir a senha fora da transação e concluir com a conta travada de novo.
 * Assim tentativas simultâneas são todas contadas, e uma troca de senha cancela
 * as que estão no meio.
 *
 * O bloqueio tem espera exponencial: cada novo bloqueio dobra o anterior, até
 * `ACCOUNT_LOCK_MAX_SECONDS`. `lockedAt` nunca é zerado: é o registro do último
 * bloqueio. "Bloqueado agora" é sempre calculado pela janela de tempo.
 */
export class LoginAttemptService {
  /**
   * @param login E-mail informado.
   * @returns A reserva; `unknown_account` sem conta; ou `locked`, sem gastar cálculo.
   * @example
   * const reserved = await service.reserve(login)
   */
  async reserve(login: string): Promise<Reserved> {
    const found = await User.findForAuth([...AUTH_UIDS], login)
    if (!found) return { kind: 'unknown_account' }

    return db.transaction(async (trx): Promise<Reserved> => {
      const user = await this.#lock(found.id, trx)
      if (!user) return { kind: 'unknown_account' }

      const locked = this.#lockError(user)
      if (locked) return { kind: 'locked', userId: user.id, error: locked }

      const attempt = await AuthLoginAttempt.create(
        {
          userId: user.id,
          status: CredentialAttemptStatus.PENDING,
          expiresAt: DateTime.now().plus({ seconds: LOGIN_ATTEMPT_TTL_SECONDS }),
        },
        { client: trx }
      )
      return {
        kind: 'reserved',
        reservation: {
          attemptId: attempt.id,
          userId: user.id,
          passwordHash: user.passwordHash,
        },
      }
    })
  }

  /**
   * Conclui a tentativa. O desfecho é devolvido, não lançado: uma exceção
   * desfaria a contagem da senha errada.
   *
   * @param reservation Devolvida por `reserve`.
   * @param valid Se a senha conferiu.
   * @param openSession Cria a sessão na mesma transação, com a conta travada.
   * @returns O desfecho, já gravado.
   * @example
   * const outcome = await service.finish(reservation, valid, (user, trx) => open(user, trx))
   */
  async finish<Session>(
    reservation: LoginReservation,
    valid: boolean,
    openSession: (user: User, trx: TransactionClientContract) => Promise<Session>
  ): Promise<LoginOutcome<Session>> {
    return db.transaction(async (trx): Promise<LoginOutcome<Session>> => {
      const user = await this.#lock(reservation.userId, trx)
      const attempt = await AuthLoginAttempt.query({ client: trx })
        .where('id', reservation.attemptId)
        .forUpdate()
        .first()

      if (
        !user ||
        attempt?.status !== CredentialAttemptStatus.PENDING ||
        user.passwordHash !== reservation.passwordHash
      ) {
        return { kind: 'cancelled' }
      }
      if (attempt.expiresAt <= DateTime.now()) {
        await this.#close(attempt, CredentialAttemptStatus.CANCELLED)
        return { kind: 'expired' }
      }

      await this.#close(
        attempt,
        valid ? CredentialAttemptStatus.SUCCEEDED : CredentialAttemptStatus.FAILED
      )
      // Outra tentativa pode ter bloqueado a conta enquanto esta era conferida
      const locked = this.#lockError(user)
      if (locked) return { kind: 'refused', error: locked }

      if (!valid) {
        await this.#recordFailure(user)
        return { kind: 'wrong_password' }
      }

      try {
        assertAccountCanSignIn(user)
      } catch (error) {
        return { kind: 'refused', error }
      }

      if (user.loginAttempts > 0) {
        user.loginAttempts = 0
        await user.save()
      }
      return { kind: 'signed_in', user, session: await openSession(user, trx) }
    })
  }

  /**
   * Libera uma reserva cuja senha não chegou a ser conferida (ex.: fila cheia).
   *
   * @param reservation Devolvida por `reserve`.
   * @returns Nada.
   * @example
   * await service.abandon(reservation)
   */
  async abandon(reservation: LoginReservation): Promise<void> {
    await AuthLoginAttempt.query()
      .where('id', reservation.attemptId)
      .where('status', CredentialAttemptStatus.PENDING)
      .update({
        status: CredentialAttemptStatus.CANCELLED,
        finishedAt: DateTime.now().toSQL(),
      })
  }

  /**
   * Cancela os logins em andamento de uma conta cuja identidade mudou.
   *
   * @param userId Conta, com a linha já travada por `trx`.
   * @param trx Transação da mudança.
   * @returns Nada.
   * @example
   * await new LoginAttemptService().cancelPending(user.id, trx)
   */
  async cancelPending(userId: string, trx: TransactionClientContract): Promise<void> {
    await AuthLoginAttempt.query({ client: trx })
      .where('userId', userId)
      .where('status', CredentialAttemptStatus.PENDING)
      .update({
        status: CredentialAttemptStatus.CANCELLED,
        finishedAt: DateTime.now().toSQL(),
      })
  }

  #lock(userId: string, trx: TransactionClientContract): Promise<User | null> {
    return User.query({ client: trx }).where('id', userId).forUpdate().first()
  }

  async #close(attempt: AuthLoginAttempt, status: CredentialAttemptStatus): Promise<void> {
    await attempt.merge({ status, finishedAt: DateTime.now() }).save()
  }

  #lockDurationSeconds(lockCount: number): number {
    return Math.min(ACCOUNT_LOCK_BASE_SECONDS * 2 ** (lockCount - 1), ACCOUNT_LOCK_MAX_SECONDS)
  }

  #lockError(user: User): AccountLockedException | null {
    if (!user.lockedAt) return null

    const unlockAt = user.lockedAt.plus({ seconds: this.#lockDurationSeconds(user.lockCount) })
    const now = DateTime.now()
    if (now >= unlockAt) return null

    const retryAfterSeconds = Math.ceil(unlockAt.diff(now, 'seconds').seconds)
    return new AccountLockedException(
      `Conta temporariamente bloqueada. Tente novamente em ${retryAfterSeconds} segundos.`,
      retryAfterSeconds
    )
  }

  /**
   * Bloqueia ao atingir `MAX_FAILED_LOGIN_ATTEMPTS`. Se o último bloqueio foi há
   * mais de `LOCK_COUNT_DECAY_DAYS`, é um incidente isolado: a duração recomeça.
   */
  async #recordFailure(user: User): Promise<void> {
    user.loginAttempts += 1

    if (user.loginAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
      if (
        user.lockedAt &&
        DateTime.now().diff(user.lockedAt, 'days').days > LOCK_COUNT_DECAY_DAYS
      ) {
        user.lockCount = 0
      }

      user.lockedAt = DateTime.now()
      user.lockCount += 1
      user.loginAttempts = 0
    }

    await user.save()
  }
}
