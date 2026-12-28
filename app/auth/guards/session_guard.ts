import AccessExpiredException from '#exceptions/auth/access_expired_exception'
import ContextChangedException from '#exceptions/auth/context_changed_exception'
import InvalidAccessTokenException from '#exceptions/auth/invalid_access_token_exception'
import type User from '#models/user'
import { bindActor } from '#services/auth/session/authorized_transaction'
import { sessionEngine } from '#services/auth/session/session_engine'
import type { AccessTokenRejection, Principal } from '#types/services/auth/session'
import { sessionProofOf } from '#utils/browser_binding'
import { errors, symbols } from '@adonisjs/auth'
import type { AuthClientResponse, GuardContract } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'

const REJECTIONS: Record<AccessTokenRejection, () => Error> = {
  expired: () => new AccessExpiredException(),
  context_changed: () => new ContextChangedException(),
  invalid: () => new InvalidAccessTokenException(),
}

const BEARER = /^Bearer (\S+)$/i

/**
 * Guard das sessões (ADR-0049), em dois passos: `identify` confere o access token e o
 * vínculo com o navegador em memória; `authenticate` confirma no PostgreSQL que a
 * sessão, a conta e o papel ainda valem. Nenhum dos dois consulta o Dragonfly.
 */
export class SessionGuard implements GuardContract<User> {
  declare [symbols.GUARD_KNOWN_EVENTS]: {}

  driverName = 'session' as const
  authenticationAttempted = false
  isAuthenticated = false
  user?: User
  /** Quem o access token diz ser. Sozinho, só autoriza a leitura de feed do apoiador. */
  principal?: Principal

  readonly #ctx: HttpContext
  #binding?: Buffer

  constructor(ctx: HttpContext) {
    this.#ctx = ctx
  }

  /**
   * Confere o access token sem consultar nada fora deste processo.
   *
   * @returns Quem faz o pedido.
   * @throws {errors.E_UNAUTHORIZED_ACCESS} Pedido sem credenciais.
   * @throws {AccessExpiredException} Token íntegro, mas vencido.
   * @throws {ContextChangedException} A tela pertence a outra sessão.
   * @throws {InvalidAccessTokenException} Qualquer outro problema com o token.
   */
  async identify(): Promise<Principal> {
    if (this.principal) return this.principal

    const { request } = this.#ctx
    const [, accessToken] = BEARER.exec(request.header('authorization') ?? '') ?? []
    if (!accessToken) throw this.#unauthorized()
    const proof = sessionProofOf(request)
    if (!proof) throw new InvalidAccessTokenException()

    const { tokens } = await sessionEngine()
    const verified = await tokens.verify(accessToken, proof)
    if (!verified.ok) throw REJECTIONS[verified.reason]()

    this.#binding = proof.binding
    this.principal = verified.principal
    return verified.principal
  }

  /**
   * Confirma no banco a sessão de `identify` e carrega a conta.
   *
   * @returns A conta, como está agora.
   * @throws {SessionEndedException} Sessão, conta ou papel já não valem.
   * @throws {AuthorityUnavailableException} O banco não respondeu.
   */
  async authenticate(): Promise<User> {
    if (this.user) return this.user

    this.authenticationAttempted = true
    const principal = await this.identify()
    const { authority } = await sessionEngine()
    const user = await authority.confirm(principal, this.#binding!)
    bindActor(user, { principal, binding: this.#binding! })
    this.user = user
    this.isAuthenticated = true
    return user
  }

  getUserOrFail(): User {
    if (!this.user) throw this.#unauthorized()
    return this.user
  }

  async check(): Promise<boolean> {
    try {
      await this.authenticate()
      return true
    } catch (error) {
      // NOTE: uma indisponibilidade não é "visitante": só a falta de sessão responde `false`
      if ((error as { status?: number }).status === 401) return false
      throw error
    }
  }

  /** Uma sessão de teste vem da rota de login, com escritor e banco de verdade. */
  async authenticateAsClient(): Promise<AuthClientResponse> {
    throw new Error('use `loginAs` nos testes: ele abre uma sessão real')
  }

  #unauthorized() {
    return new errors.E_UNAUTHORIZED_ACCESS('Unauthorized access', {
      guardDriverName: this.driverName,
    })
  }
}
