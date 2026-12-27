import { parseRateLimitOverrides } from '#utils/rate_limit_overrides'
import { test } from '@japa/runner'

test.group('parseRateLimitOverrides', () => {
  test('sem valor não troca nenhum limite', ({ assert }) => {
    assert.deepEqual(parseRateLimitOverrides(undefined), {})
    assert.deepEqual(parseRateLimitOverrides(' , '), {})
  })

  test('lê políticas de ritmo e de janela', ({ assert }) => {
    assert.deepEqual(parseRateLimitOverrides('login_ip=500:20, login_email=4:120'), {
      login_ip: { perMinute: 500, burst: 20 },
      login_email: { limit: 4, windowSeconds: 120 },
    })
  })

  test('recusa "{0}"')
    .with([
      'login_ip',
      'login_ip=500',
      'login_ip=0:0',
      'login_ip=10:0',
      'login_ip=10:20',
      'login_ip=-5:1',
      'login_email=0:60',
      'inexistente=10:5',
      'constructor=10:5',
      'login_ip=99999999999999999999:1',
    ])
    .run(({ assert }, value) => {
      assert.throws(() => parseRateLimitOverrides(value), /RATE_LIMIT_OVERRIDES/)
    })
})
