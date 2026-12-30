import dbConfig from '#config/database'
import { test } from '@japa/runner'

test.group('config/database', () => {
  test('o pool tem teto e desiste antes de uma requisição expirar', ({ assert }) => {
    const { validate, ...limits } = dbConfig.connections.postgres.pool!
    assert.deepEqual(limits, { min: 0, max: 10, acquireTimeoutMillis: 5000 })
    assert.isFunction(validate, 'confere cada conexão antes de usar de novo')
  })

  test('fora do servidor HTTP, uma consulta pode ser longa', ({ assert }) => {
    const { connection } = dbConfig.connections.postgres
    assert.notProperty(connection, 'query_timeout')
    assert.notProperty(connection, 'statement_timeout')
  })
})
