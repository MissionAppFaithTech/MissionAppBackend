import dbConfig from '#config/database'
import { queryLimitFor } from '#utils/query_limit'
import { test } from '@japa/runner'

test.group('config/database', () => {
  test('o pool tem teto e desiste antes de uma requisição expirar', ({ assert }) => {
    const { validate, ...limits } = dbConfig.connections.postgres.pool!
    assert.deepEqual(limits, { min: 0, max: 10, acquireTimeoutMillis: 5000 })
    assert.isFunction(validate, 'confere cada conexão antes de usar de novo')
  })

  test('{role} espera até {expected} ms por consulta')
    .with([
      { role: 'um pedido', environment: 'web', command: undefined, expected: 10_000 },
      { role: 'um worker', environment: 'console', command: 'queue:workers', expected: 60_000 },
      {
        role: 'uma limpeza',
        environment: 'console',
        command: 'queue:auth-cleanup',
        expected: 60_000,
      },
      {
        role: 'uma migration',
        environment: 'console',
        command: 'migration:run',
        expected: 900_000,
      },
      { role: 'um comando', environment: 'console', command: 'admin:create', expected: 900_000 },
      { role: 'o repl', environment: 'repl', command: undefined, expected: 900_000 },
    ] as const)
    .run(({ assert }, { environment, command, expected }) => {
      assert.equal(queryLimitFor({ environment, command }), expected)
    })

  test('cada limite tem a sua configuração', ({ assert }) => {
    const settings = { requestMs: 1, workerMs: 2, commandMs: 3 }
    assert.equal(queryLimitFor({ environment: 'web', ...settings }), 1)
    assert.equal(
      queryLimitFor({ environment: 'console', command: 'queue:workers', ...settings }),
      2
    )
    assert.equal(
      queryLimitFor({ environment: 'console', command: 'migration:run', ...settings }),
      3
    )
  })
})
