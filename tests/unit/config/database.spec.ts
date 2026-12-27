import dbConfig from '#config/database'
import { test } from '@japa/runner'

test.group('config/database', () => {
  test('o pool tem teto e desiste antes de uma requisição expirar', ({ assert }) => {
    assert.deepEqual(dbConfig.connections.postgres.pool, {
      min: 0,
      max: 10,
      acquireTimeoutMillis: 5000,
    })
  })
})
