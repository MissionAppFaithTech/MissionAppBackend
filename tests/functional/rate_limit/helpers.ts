import type { PacePolicyName, WindowPolicyName } from '#constants/rate_limit'
import { failFastConnection, redisConnection } from '#config/redis'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import env from '#start/env'
import type { RateLimitOverrides } from '#types/services/shared/rate_limit'
import app from '@adonisjs/core/services/app'
import type { ApiResponse } from '@japa/api-client'
import { Redis } from 'ioredis'

/** Apaga os contadores de limite do banco do Dragonfly usado pelos testes. */
export async function clearRateLimits(): Promise<void> {
  const redis = new Redis(redisConnection)
  try {
    for await (const keys of redis.scanStream({ match: 'rl:test:*', count: 500 })) {
      if ((keys as string[]).length > 0) await redis.del(...(keys as string[]))
    }
  } finally {
    await redis.quit()
  }
}

function override(overrides: RateLimitOverrides): () => void {
  const previous = env.get('RATE_LIMIT_OVERRIDES')
  const rawValue = process.env.RATE_LIMIT_OVERRIDES
  env.set('RATE_LIMIT_OVERRIDES', { ...previous, ...overrides })

  return () => {
    env.set('RATE_LIMIT_OVERRIDES', previous)
    // NOTE: `env.set` grava "[object Object]" em `process.env`, e um processo
    // iniciado por outro teste herdaria uma configuração inválida
    if (rawValue === undefined) delete process.env.RATE_LIMIT_OVERRIDES
    else process.env.RATE_LIMIT_OVERRIDES = rawValue
  }
}

/**
 * Libera rajadas na política `name`, para testes de concorrência no banco que
 * disparam mais pedidos simultâneos do que uma pessoa faria.
 *
 * @returns Função que restaura os limites; serve de cleanup do `group.each.setup`.
 */
export function allowBurst(name: PacePolicyName): () => void {
  return override({ [name]: { perMinute: 60_000, burst: 1_000 } })
}

/**
 * Roda `fn` com a política `name` reduzida a `burst` pedidos e reposição de
 * `perMinute`: o teste esgota o limite com poucas requisições reais.
 */
export async function withPaceLimit<T>(
  name: PacePolicyName,
  burst: number,
  fn: () => Promise<T>,
  perMinute = 1
): Promise<T> {
  const restore = override({ [name]: { perMinute, burst } })
  try {
    return await fn()
  } finally {
    restore()
  }
}

/**
 * Roda `fn` com a política de janela `name` reduzida a `limit` pedidos a cada
 * `windowSeconds`.
 */
export async function withWindowLimit<T>(
  name: WindowPolicyName,
  limit: number,
  fn: () => Promise<T>,
  windowSeconds = 60
): Promise<T> {
  const restore = override({ [name]: { limit, windowSeconds } })
  try {
    return await fn()
  } finally {
    restore()
  }
}

/** Porta fechada: a conexão é recusada na hora, como num Dragonfly parado. */
const CLOSED_PORT = 1

/**
 * Roda `fn` com o limitador apontando para um Dragonfly que recusa conexões. O
 * cache geral continua no ar.
 */
export async function withLimiterDown<T>(fn: () => Promise<T>): Promise<T> {
  const redis = new Redis({ ...failFastConnection, port: CLOSED_PORT, lazyConnect: true })
  const limiter = new RateLimiter(redis)
  app.container.swap(RateLimiter, () => limiter)
  try {
    return await fn()
  } finally {
    app.container.restore(RateLimiter)
    redis.disconnect()
  }
}

/** Envia o pedido e confere o status da resposta. */
export async function expectStatus(
  request: PromiseLike<ApiResponse>,
  status: number
): Promise<void> {
  const response = await request
  response.assertStatus(status)
}

/** O limite deixou passar: qualquer status serve, menos o 429. */
export async function expectAccepted(request: PromiseLike<ApiResponse>): Promise<void> {
  const response = await request
  if (response.status() === 429) throw new Error('pedido recusado pelo limite (429)')
}
