import { ACCESS_TTL_SECONDS, WEB_CHANNEL } from '#constants/auth_session'
import { UserRole } from '#enums/user/user_role'
import type { AccessTokenConfig } from '#services/auth/session/session_config'
import type {
  AccessTokenIdentity,
  AccessTokenRejection,
  AccessTokenSubject,
  Principal,
} from '#types/services/auth/session'
import { equalBytes } from '#utils/session_secret'
import { SignJWT, errors, jwtVerify } from 'jose'
import type { JWTPayload } from 'jose'
import { v7 as uuidv7 } from 'uuid'

const ALGORITHM = 'HS256'
const TYPE = 'at+jwt'
/** Diferença aceita entre relógios para um token emitido "no futuro". Nunca estende `exp`. */
const CLOCK_SKEW_SECONDS = 5
const SHA256_BYTES = 32
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const REQUIRED_CLAIMS = ['iss', 'aud', 'sub', 'jti', 'iat', 'exp']

const ROLES = new Set<unknown>(Object.values(UserRole))
const isUuid = (value: unknown) => typeof value === 'string' && CANONICAL_UUID.test(value)

/** Resultado da conferência local de um access token. */
export type AccessTokenVerification =
  { ok: true; principal: Principal } | { ok: false; reason: AccessTokenRejection }

/**
 * Assina e confere os access tokens (ADR-0049). A conferência é toda em memória:
 * não consulta banco nem Dragonfly, então não sabe se a sessão foi revogada. Só a
 * leitura de feed do apoiador pode depender apenas dela.
 */
export class AccessTokenService {
  readonly #config: AccessTokenConfig

  /** @param config Chaves e identificação (`accessTokenConfig`). */
  constructor(config: AccessTokenConfig) {
    this.#config = config
  }

  /**
   * Escolhe a identidade de um token antes de assiná-lo, para guardá-la com a troca.
   *
   * @returns `jti` novo e o `kid` da chave ativa.
   * @example
   * const identity = tokens.newIdentity()
   */
  newIdentity(): AccessTokenIdentity {
    return { accessTokenId: uuidv7(), accessKeyId: this.#config.activeKid }
  }

  /**
   * @param subject Sessão confirmada pelo login ou por uma troca aceita.
   * @param issuedAt Segundos UTC da emissão.
   * @param identity `jti` e chave; os mesmos valores assinam o mesmo token.
   * @returns O token e o vencimento, que nunca passa do fim da sessão.
   * @throws {Error} Sessão sem tempo restante, ou uma chave que esta réplica não tem.
   * @example
   * const { accessToken, accessExpiresAt } = await tokens.issue(subject, issuedAt)
   */
  async issue(
    subject: AccessTokenSubject,
    issuedAt: number,
    { accessTokenId, accessKeyId }: AccessTokenIdentity = this.newIdentity()
  ): Promise<{ accessToken: string; accessExpiresAt: number }> {
    const { issuer, audience, writerEpoch } = this.#config
    const accessExpiresAt = Math.min(
      issuedAt + ACCESS_TTL_SECONDS,
      subject.idleExpiresAt,
      subject.absoluteExpiresAt
    )
    if (accessExpiresAt <= issuedAt || issuedAt < subject.loginAt) {
      throw new Error('a sessão não tem tempo restante para um access token')
    }

    const accessToken = await new SignJWT({
      fid: subject.familyId,
      ctx: subject.contextId,
      bnd: subject.binding.toString('base64url'),
      browser_jkt: subject.browserKey.toString('base64url'),
      channel: WEB_CHANNEL,
      role: subject.role,
      writerEpoch,
    })
      .setProtectedHeader({ alg: ALGORITHM, typ: TYPE, kid: accessKeyId })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subject.userId)
      .setJti(accessTokenId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(accessExpiresAt)
      .sign(this.#keyOf(accessKeyId))
    return { accessToken, accessExpiresAt }
  }

  /**
   * Confere assinatura, prazo, canal, época e vínculo com o navegador.
   *
   * @param accessToken Token recebido.
   * @param proof Vínculo e contexto recebidos com o pedido.
   * @returns Quem faz o pedido, ou por que o token não vale.
   * @example
   * const result = await tokens.verify(token, { binding, contextId })
   */
  async verify(
    accessToken: string,
    proof: { binding: Buffer; contextId: string }
  ): Promise<AccessTokenVerification> {
    const { payload, expired } = await this.#decode(accessToken)
    // NOTE: um token vencido de outro navegador é inválido, e não um pedido de renovação
    const principal = payload && this.#principalOf(payload, proof.binding)
    if (!principal) return { ok: false, reason: 'invalid' }
    if (principal.contextId !== proof.contextId) return { ok: false, reason: 'context_changed' }
    return expired ? { ok: false, reason: 'expired' } : { ok: true, principal }
  }

  /** Assinatura, tipo, emissor, destinatário e prazo. O jose só acusa vencimento de um token íntegro. */
  async #decode(accessToken: string): Promise<{ payload?: JWTPayload; expired: boolean }> {
    try {
      const { payload } = await jwtVerify(accessToken, ({ kid }) => this.#keyOf(kid), {
        algorithms: [ALGORITHM],
        typ: TYPE,
        issuer: this.#config.issuer,
        audience: this.#config.audience,
        requiredClaims: REQUIRED_CLAIMS,
      })
      return { payload, expired: false }
    } catch (error) {
      return error instanceof errors.JWTExpired
        ? { payload: error.payload, expired: true }
        : { expired: false }
    }
  }

  #keyOf(kid: string | undefined): Uint8Array {
    const key = kid === undefined ? undefined : this.#config.keys.get(kid)
    if (!key) throw new errors.JOSEError('kid desconhecido')
    return key
  }

  #principalOf(payload: JWTPayload, binding: Buffer): Principal | null {
    const { sub, fid, ctx, bnd, jti, role, channel, writerEpoch, exp } = payload
    const browserKey = Buffer.from(String(payload.browser_jkt), 'base64url')
    const checks = [
      [sub, fid, ctx, jti].every(isUuid),
      ROLES.has(role),
      channel === WEB_CHANNEL,
      writerEpoch === this.#config.writerEpoch,
      hasValidTimes(payload),
      sameBinding(bnd, binding),
      browserKey.length === SHA256_BYTES,
    ]
    if (!checks.every(Boolean)) return null
    return {
      id: String(sub),
      browserKey,
      role: role as UserRole,
      familyId: String(fid),
      contextId: String(ctx),
      writerEpoch: this.#config.writerEpoch,
      accessExpiresAt: Number(exp),
    }
  }
}

function hasValidTimes({ iat = Number.NaN, exp = Number.NaN }: JWTPayload): boolean {
  const lifetime = exp - iat
  const now = Math.floor(Date.now() / 1000)
  const checks = [
    [iat, exp].every(Number.isSafeInteger),
    iat <= now + CLOCK_SKEW_SECONDS,
    lifetime > 0,
    lifetime <= ACCESS_TTL_SECONDS,
  ]
  return checks.every(Boolean)
}

function sameBinding(claim: unknown, binding: Buffer): boolean {
  return typeof claim === 'string' && equalBytes(Buffer.from(claim, 'base64url'), binding)
}
