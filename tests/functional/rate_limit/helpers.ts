import cache from '#services/shared/cache/cache'

/**
 * Roda `fn` com o contador de rate limit `key` já em `attempts`, em vez de
 * disparar centenas de requisições, e apaga a chave no fim para não afetar
 * outras execuções.
 */
export async function withRateLimitAt<T>(
  key: string,
  attempts: number,
  fn: () => Promise<T>
): Promise<T> {
  await cache.set(key, String(attempts), 60)
  try {
    return await fn()
  } finally {
    await cache.del(key)
  }
}
