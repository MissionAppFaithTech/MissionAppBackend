import { validateRateLimitConfiguration } from '#services/shared/rate_limit/validate_rate_limit_config'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

const secret = () => randomBytes(32).toString('hex')
const production = () => ({
  nodeEnv: 'production' as const,
  appKey: secret(),
  bffSharedSecret: secret(),
  rateLimitKey: secret(),
})

test.group('validateRateLimitConfiguration', () => {
  test('aceita produção com os dois segredos fortes e distintos', ({ assert }) => {
    assert.doesNotThrow(() => validateRateLimitConfiguration(production()))
  })

  test('recusa produção sem {$self} ou com ele fraco')
    .with(['bffSharedSecret', 'rateLimitKey'] as const)
    .run(({ assert }, field) => {
      const name = field === 'rateLimitKey' ? /AUTH_RATE_LIMIT_KEY/ : /BFF_SHARED_SECRET/
      for (const value of [undefined, '', '   ', 'curto', 'a'.repeat(64)]) {
        assert.throws(
          () => validateRateLimitConfiguration({ ...production(), [field]: value }),
          name
        )
      }
    })

  test('recusa a chave dos limites igual a outro segredo', ({ assert }) => {
    const config = production()
    assert.throws(
      () => validateRateLimitConfiguration({ ...config, rateLimitKey: config.appKey }),
      /distinta/
    )
    assert.throws(
      () => validateRateLimitConfiguration({ ...config, rateLimitKey: config.bffSharedSecret }),
      /distinta/
    )
  })

  test('em desenvolvimento os dois são opcionais', ({ assert }) => {
    assert.doesNotThrow(() =>
      validateRateLimitConfiguration({ nodeEnv: 'development', appKey: secret() })
    )
  })
})
