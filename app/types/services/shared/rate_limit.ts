import type { PacePolicyName, WindowPolicyName } from '#constants/rate_limit'

/** Quem o limite conta: a origem da requisição ou a identidade por trás dela. */
export type RateLimitSubject = 'ip' | 'user' | 'browser' | 'email' | 'code' | 'session'

/**
 * O que fazer quando o Dragonfly do limitador não responde (ADR-0047):
 * `deny` recusa com 503, `local` usa um limite na memória do processo e
 * `allow` segue sem limite (só para sair da conta).
 */
type RateLimitFallback = 'deny' | 'local' | 'allow'

/** Ritmo contínuo: `perMinute` permissões repostas por minuto, com reserva de `burst`. */
export type PaceRate = { perMinute: number; burst: number }

/** Janela fixa: até `limit` pedidos a cada `windowSeconds`, contados do primeiro. */
export type WindowRate = { limit: number; windowSeconds: number }

type PolicyBase = { subject: RateLimitSubject; message: string }

export type PacePolicy = PaceRate & PolicyBase & { fallback: Exclude<RateLimitFallback, 'allow'> }

export type WindowPolicy = WindowRate &
  PolicyBase & { fallback: Exclude<RateLimitFallback, 'local'> }

/** Valores de `RATE_LIMIT_OVERRIDES`, por nome de política. */
export type RateLimitOverrides = Partial<
  Record<PacePolicyName, PaceRate> & Record<WindowPolicyName, WindowRate>
>

/** Resultado de uma consulta ao limitador. */
export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number }
