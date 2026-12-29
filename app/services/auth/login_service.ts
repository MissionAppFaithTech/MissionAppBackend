import { AuthenticationStatus } from '#enums/authentication_audit/authentication_status'
import LoginAttempted from '#events/auth/login_attempted'
import AuthBusyException from '#exceptions/auth/auth_busy_exception'
import type User from '#models/user'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import type { LoginOutcome, LoginReservation } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { sessionEngine } from '#services/auth/session/session_engine'
import type { BrowserProof, IssuedSession } from '#types/services/auth/session'
import { errors } from '@adonisjs/auth'

type LoginInput = {
  login: string
  password: string
  /** O navegador que está entrando (`signedBrowserOrFail`). */
  browser: BrowserProof
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}

/**
 * Entrada com e-mail e senha (ADR-0048). É o único caminho que confere a senha
 * de um login, com bloqueio por tentativas, fila de senhas e auditoria.
 */
export class LoginService {
  #attempts = new LoginAttemptService()

  /**
   * @param input E-mail, senha, navegador e cancelamento.
   * @returns O usuário e a sessão nova.
   * @throws {errors.E_INVALID_CREDENTIALS} Conta inexistente ou senha errada, sem distinção.
   * @throws {AccountLockedException} Conta bloqueada por excesso de tentativas.
   * @throws {AccountDeactivatedException} Senha certa, mas a conta foi desativada.
   * @throws {ApprovalPendingException} Senha certa, mas o cadastro ainda não foi aprovado.
   * @throws {AuthBusyException} Fila de senhas cheia: nada foi conferido nem contado.
   * @throws {AuthUnavailableException} Escritor das sessões fora do ar.
   * @example
   * const { user, issued } = await new LoginService().execute({ login, password, browser })
   */
  async execute({
    login,
    password,
    browser,
    signal,
  }: LoginInput): Promise<{ user: User; issued: IssuedSession }> {
    const reserved = await this.#attempts.reserve(login)

    if (reserved.kind === 'locked') {
      await LoginAttempted.dispatch(reserved.userId, AuthenticationStatus.BLOCKED)
      throw reserved.error
    }
    if (reserved.kind === 'unknown_account') {
      // O mesmo cálculo de uma conta real, para o tempo não revelar que ela não existe
      await new PasswordHasherService().matches('login', null, password, signal)
      await LoginAttempted.dispatch(null, AuthenticationStatus.USER_NOT_EXISTS)
      throw this.#invalidCredentials()
    }

    const { reservation } = reserved
    const valid = await this.#verify(reservation, password, signal)
    const outcome = await this.#finish(reservation, valid, browser)

    switch (outcome.kind) {
      case 'signed_in': {
        await LoginAttempted.dispatch(reservation.userId, AuthenticationStatus.SUCCESS)
        return { user: outcome.user, issued: outcome.session }
      }
      case 'wrong_password':
      case 'cancelled':
        await LoginAttempted.dispatch(reservation.userId, AuthenticationStatus.INCORRECT_PASSWORD)
        throw this.#invalidCredentials()
      case 'refused':
        await LoginAttempted.dispatch(reservation.userId, AuthenticationStatus.BLOCKED)
        throw outcome.error
      case 'expired':
        throw new AuthBusyException()
      default: {
        const unhandled: never = outcome
        return unhandled
      }
    }
  }

  /** Abre a sessão na transação que conclui o login; sem ela, a tentativa não conta. */
  async #finish(
    reservation: LoginReservation,
    valid: boolean,
    browser: BrowserProof
  ): Promise<LoginOutcome<IssuedSession>> {
    const { sessions } = await sessionEngine()
    try {
      return await this.#attempts.finish(reservation, valid, (user, trx) =>
        sessions.open(user, browser, trx)
      )
    } catch (error) {
      await this.#attempts.abandon(reservation)
      throw error
    }
  }

  async #verify(
    reservation: LoginReservation,
    password: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    try {
      return await new PasswordHasherService().matches(
        'login',
        reservation.passwordHash,
        password,
        signal
      )
    } catch (error) {
      await this.#attempts.abandon(reservation)
      throw error
    }
  }

  #invalidCredentials() {
    return new errors.E_INVALID_CREDENTIALS('Invalid user credentials')
  }
}
