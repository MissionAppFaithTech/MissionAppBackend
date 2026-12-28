import { AuthenticationStatus } from '#enums/authentication_audit/authentication_status'
import LoginAttempted from '#events/auth/login_attempted'
import AuthBusyException from '#exceptions/auth/auth_busy_exception'
import type User from '#models/user'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { TokenIssuanceService } from '#services/auth/token_issuance_service'
import type { AuthContext } from '#types/http/context'
import type { DeviceMetadata } from '#types/services/auth/refresh_token'
import type { IssuedTokens } from '#types/services/auth/token_issuance'
import { settleAll } from '#utils/settle_all'
import { errors } from '@adonisjs/auth'

type LoginInput = {
  login: string
  password: string
  meta: DeviceMetadata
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
   * @param auth Guard da requisição, que assina o access token.
   * @param input E-mail, senha, aparelho e cancelamento.
   * @returns O usuário e os tokens da sessão nova.
   * @throws {errors.E_INVALID_CREDENTIALS} Conta inexistente ou senha errada, sem distinção.
   * @throws {AccountLockedException} Conta bloqueada por excesso de tentativas.
   * @throws {AccountDeactivatedException} Senha certa, mas a conta foi desativada.
   * @throws {ApprovalPendingException} Senha certa, mas o cadastro ainda não foi aprovado.
   * @throws {AuthBusyException} Fila de senhas cheia: nada foi conferido nem contado.
   * @example
   * const { user, tokens } = await new LoginService().execute(auth, { login, password, meta })
   */
  async execute(
    auth: AuthContext,
    { login, password, meta, signal }: LoginInput
  ): Promise<{ user: User; tokens: IssuedTokens }> {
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
    const refreshTokens = new RefreshTokenService()
    const outcome = await this.#attempts.finish(reservation, valid, (user, trx) =>
      new TokenIssuanceService().issueWithin(auth, user, meta, refreshTokens, trx)
    )

    switch (outcome.kind) {
      case 'signed_in': {
        const { tokens, replacedFamilies } = outcome.session
        const revocation = new AuthRevocationService()
        await settleAll(replacedFamilies.map((familyId) => revocation.blockFamily(familyId)))
        await LoginAttempted.dispatch(reservation.userId, AuthenticationStatus.SUCCESS)
        return { user: outcome.user, tokens }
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

  async #verify(
    reservation: { attemptId: string; userId: string; passwordHash: string },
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
