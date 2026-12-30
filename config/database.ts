import env from '#start/env'
import { queryLimit } from '#utils/query_limit'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/lucid'

// NOTE: só os pedidos das pessoas têm limite: com o banco travado, desistem em vez de esperar
// sem fim (ADR-0051). Workers, migrations e comandos podem ter consultas longas.
const limit = queryLimit(
  app.getEnvironment() === 'web' ? env.get('DB_QUERY_TIMEOUT_MS', 10_000) : undefined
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
