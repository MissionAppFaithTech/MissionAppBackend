import { PACE_POLICIES, WINDOW_POLICIES } from '#constants/rate_limit'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { test } from '@japa/runner'
import type { Redis } from 'ioredis'

/** Valores de produção aprovados no ADR-0047: [por minuto, reserva]. */
const PRODUCTION_PACE = {
  login_ip: [8000, 100],
  signup_ip: [8000, 100],
  username_availability_ip: [20000, 250],
  envelope_key_ip: [20000, 250],
  browser_admission_ip: [20000, 250],
  public_profile: [60000, 500],
  public_content: [60000, 500],
  public_donation: [24000, 200],
  catalog_faith_communities: [30000, 250],
  catalog_missionary_agencies: [30000, 250],
  session_check: [30, 5],
  refresh_session: [10, 3],
  user_read: [1200, 20],
  user_engagement: [180, 10],
  user_write: [120, 8],
  user_upload_start: [30, 4],
  user_upload_completion: [60, 8],
}

/** Valores de produção aprovados no ADR-0047: [limite, minutos]. */
const PRODUCTION_WINDOWS = {
  login_email: [10, 5],
  login_browser: [15, 5],
  supporter_signup_email: [3, 15],
  supporter_signup_browser: [10, 15],
  missionary_signup_email: [3, 30],
  missionary_signup_browser: [5, 30],
  username_availability_browser: [30, 1],
  forgot_password_ip: [300, 15],
  forgot_password_browser: [5, 15],
  forgot_password_email: [3, 15],
  reset_password_ip: [600, 15],
  reset_password_browser: [5, 15],
  reset_password_code: [5, 15],
  password_confirmation_ip: [600, 15],
  password_confirmation_session: [20, 15],
  logout_session: [5, 1],
  logout_all_user: [5, 1],
}

/** Conexão que responde sempre `reply`, para simular respostas fora do contrato. */
const limiterAnswering = (reply: unknown) => {
  const answer = async () => reply
  return new RateLimiter({
    status: 'ready',
    on() {},
    call: answer,
    eval: answer,
  } as unknown as Redis)
}

test.group('Limites de produção (ADR-0047)', () => {
  test('a tabela de ritmo tem os valores aprovados', ({ assert }) => {
    const actual = Object.entries(PACE_POLICIES).map(([name, policy]) => [
      name,
      [policy.perMinute, policy.burst],
    ])
    assert.deepEqual(Object.fromEntries(actual), PRODUCTION_PACE)
  })

  test('a tabela de janelas tem os valores aprovados', ({ assert }) => {
    const actual = Object.entries(WINDOW_POLICIES).map(([name, policy]) => [
      name,
      [policy.limit, policy.windowSeconds / 60],
    ])
    assert.deepEqual(Object.fromEntries(actual), PRODUCTION_WINDOWS)
  })
})

test.group('RateLimiter - resposta fora do contrato', () => {
  test('nunca autoriza um login com a resposta {$self}')
    .with(['OK', null, [], [0, 100, 99, -1], [0, 100, 99, -1, 'x'], [0, 1.5, 1, 1, 1]])
    .run(async ({ assert }, reply) => {
      const limiter = limiterAnswering(reply)
      await assert.rejects(() => limiter.consume('login_ip', '203.0.113.1'), /indisponível/)
      await assert.rejects(() => limiter.consume('login_email', 'ana@example.com'), /indisponível/)
    })
})
