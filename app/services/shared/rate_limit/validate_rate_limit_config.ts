const MIN_SECRET_LENGTH = 32
const MIN_DISTINCT_CHARS = 8

export type RateLimitConfigSnapshot = {
  nodeEnv: 'development' | 'production' | 'test'
  appKey: string
  bffSharedSecret?: string
  rateLimitKey?: string
}

function assertStrongSecret(name: string, value: string | undefined): asserts value is string {
  const secret = value?.trim() ?? ''
  if (secret.length < MIN_SECRET_LENGTH || new Set(secret).size < MIN_DISTINCT_CHARS) {
    throw new Error(
      `${name} é obrigatória em produção, com no mínimo ${MIN_SECRET_LENGTH} caracteres de alta entropia.`
    )
  }
}

/**
 * Impede que a API suba em produção sem os segredos de que os limites dependem
 * (ADR-0047). Sem `BFF_SHARED_SECRET` todos os visitantes do site contariam no
 * IP do servidor do Next; sem `AUTH_RATE_LIMIT_KEY` as chaves dos contadores
 * dependeriam do `APP_KEY`, que tem outra finalidade.
 *
 * @param config Valores lidos do ambiente.
 * @throws {Error} Segredo ausente, fraco ou repetido, em produção.
 */
export function validateRateLimitConfiguration(config: RateLimitConfigSnapshot): void {
  if (config.nodeEnv !== 'production') return

  assertStrongSecret('BFF_SHARED_SECRET', config.bffSharedSecret)
  assertStrongSecret('AUTH_RATE_LIMIT_KEY', config.rateLimitKey)
  if ([config.appKey, config.bffSharedSecret].includes(config.rateLimitKey)) {
    throw new Error('AUTH_RATE_LIMIT_KEY deve ser distinta de APP_KEY e de BFF_SHARED_SECRET.')
  }
}
