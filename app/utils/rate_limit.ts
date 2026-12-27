import { PACE_POLICIES, WINDOW_POLICIES } from '#constants/rate_limit'
import type { RateLimitPolicyName } from '#constants/rate_limit'
import type { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { tooManyRequestsEnvelope } from '#utils/error_envelope'
import type { HttpContext } from '@adonisjs/core/http'

const POLICIES = { ...PACE_POLICIES, ...WINDOW_POLICIES }

/**
 * Conta a requisição na política e, ao exceder, prepara o 429 com a espera real
 * em `Retry-After` e no envelope de erro (ADR-0034, ADR-0047).
 *
 * @param ctx Contexto da requisição.
 * @param limiter Limitador do container.
 * @param policy Política da tabela.
 * @param subject Valor contado (IP, id, e-mail).
 * @returns `true` quando passou do limite (a resposta 429 já está pronta).
 * @throws {AuthUnavailableException} Limitador fora do ar numa política `deny`.
 */
export async function rejectWhenOverLimit(
  ctx: HttpContext,
  limiter: RateLimiter,
  policy: RateLimitPolicyName,
  subject: string
): Promise<boolean> {
  const decision = await limiter.consume(policy, subject)
  if (decision.allowed) return false

  const { retryAfterSeconds } = decision
  ctx.response.header('Retry-After', String(retryAfterSeconds))
  ctx.response.header('Cache-Control', 'no-store')
  ctx.response.tooManyRequests(tooManyRequestsEnvelope(POLICIES[policy].message, retryAfterSeconds))
  return true
}
