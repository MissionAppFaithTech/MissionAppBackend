import env from '#start/env'
import { queryLimit, queryLimitFor } from '#utils/query_limit'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/lucid'

// NOTE: com o banco travado, ninguém espera sem fim (ADR-0051)
const limit = queryLimit(
  queryLimitFor({
    environment: app.getEnvironment(),
    command: process.argv[2],
    requestMs: env.get('DB_QUERY_TIMEOUT_MS'),
    workerMs: env.get('DB_WORKER_QUERY_TIMEOUT_MS'),
    commandMs: env.get('DB_COMMAND_QUERY_TIMEOUT_MS'),
  })
)

const dbConfig = defineConfig({
  connection: 'postgres',
  connections: {
    postgres: {
      client: 'pg',
      connection: {
        host: env.get('DB_HOST'),
        port: env.get('DB_PORT'),
        user: env.get('DB_USER'),
        password: env.get('DB_PASSWORD'),
        database: env.get('DB_DATABASE'),
        ...limit.connection,
      },
      // NOTE: a soma de `max` de todos os processos (réplicas, workers e a
      // sobreposição do deploy) precisa caber no `max_connections` do PostgreSQL.
      // O prazo é menor que o de uma requisição: sem conexão livre, falha logo em
      // vez de acumular pedidos (ADR-0047)
      pool: {
        min: env.get('DB_POOL_MIN', 0),
        max: env.get('DB_POOL_MAX', 10),
        acquireTimeoutMillis: env.get('DB_POOL_ACQUIRE_TIMEOUT_MS', 5_000),
        ...limit.pool,
      },
      migrations: {
        naturalSort: true,
        paths: ['database/migrations'],
      },
    },
  },
})

export default dbConfig
