import cache from '#services/shared/cache/cache'
import { tooManyRequestsEnvelope } from '#utils/error_envelope'
import type { HttpContext } from '@adonisjs/core/http'

/** Janela fixa de contagem: `maxRequests` por `windowSeconds` na chave `key`. */
export type RateLimitRule = {
  key: string
  maxRequests: number
  windowSeconds: number
  message: string
}

/**
 * Conta a requisição na janela da regra e, ao exceder, prepara o 429 com
 * `Retry-After` e o envelope de erro (ADR-0034).
 *
 * @param ctx Contexto da requisição.
 * @param rule Chave, teto, janela e mensagem do limite.
 * @returns `true` quando passou do limite (a resposta 429 já está pronta).
 */
export async function rejectWhenOverLimit(ctx: HttpContext, rule: RateLimitRule): Promise<boolean> {
  const attempts = await cache.incrWithInitialTtl(rule.key, rule.windowSeconds)
  if (attempts <= rule.maxRequests) return false

  ctx.response.header('Retry-After', String(rule.windowSeconds))
  ctx.response.tooManyRequests(tooManyRequestsEnvelope(rule.message, rule.windowSeconds))
  return true
}
