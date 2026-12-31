import { FaultProxy } from '#tests/helpers/fault_proxy'
import { queryLimit } from '#utils/query_limit'
import env from '#start/env'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'

const LIMIT_MS = 500
type Cleanup = (callback: () => Promise<void>) => void

/** Um conjunto com uma só conexão, atrás de um proxy: a próxima consulta usa a mesma, ou outra. */
async function singleConnection(cleanup: Cleanup, limitMs?: number) {
  const proxy = await FaultProxy.start({ host: env.get('DB_HOST'), port: env.get('DB_PORT') })
  const name = `limite-${randomUUID()}`
  const { connection, pool } = queryLimit(limitMs)
  db.manager.add(name, {
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: proxy.port,
      user: env.get('DB_USER'),
      password: env.get('DB_PASSWORD'),
      database: env.get('DB_DATABASE'),
      ...connection,
    },
    pool: { min: 0, max: 1, acquireTimeoutMillis: 5_000, ...pool },
  })
  cleanup(async () => {
    await proxy.refuse()
    await db.manager.close(name, true)
  })
  return { proxy, client: db.connection(name) }
}

const backendOf = async (client: QueryClientContract) => {
  const { rows } = await client.rawQuery(
    'SELECT pg_backend_pid() AS pid, now() = statement_timestamp() AS alone'
  )
  return rows[0] as { pid: number; alone: boolean }
}

const elapsed = async (run: () => Promise<unknown>) => {
  const start = performance.now()
  const error = await run().then(
    () => null,
    (reason: Error) => reason
  )
  return { error, ms: performance.now() - start }
}

test.group('Limite das consultas', () => {
  test('com o banco travado, desiste no prazo, e depois volta com outra conexão', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, client } = await singleConnection(cleanup, LIMIT_MS)
    const before = await backendOf(client)
    await proxy.freeze()

    const stuck = await elapsed(() => client.rawQuery('SELECT 1'))

    assert.isNotNull(stuck.error)
    assert.isBelow(stuck.ms, LIMIT_MS * 4)
    await proxy.restore()
    const after = await backendOf(client)
    assert.notEqual(after.pid, before.pid)
  })

  test('uma transação que travou nunca sobra para o próximo pedido', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, client } = await singleConnection(cleanup, LIMIT_MS)
    const table = `limite_${randomUUID().replaceAll('-', '')}`
    // NOTE: pela conexão comum: o prazo curto é só do que o teste observa
    await db.rawQuery(`CREATE TABLE ${table} (id int)`)
    cleanup(async () => void (await db.rawQuery(`DROP TABLE ${table}`)))
    const before = await backendOf(client)

    const failed = await elapsed(() =>
      client.transaction(async (trx) => {
        await trx.rawQuery(`INSERT INTO ${table} VALUES (1)`)
        await proxy.freeze()
        await trx.rawQuery(`INSERT INTO ${table} VALUES (2)`)
      })
    )
    assert.isNotNull(failed.error)
    // A rede volta sem perder nada: a conexão antiga responde de novo, com a transação aberta
    proxy.thaw()
    await new Promise((resolve) => setTimeout(resolve, 100))

    const after = await backendOf(client)
    assert.notEqual(after.pid, before.pid)
    assert.isTrue(after.alone, 'a consulta não pode cair dentro de outra transação')
    const { rows } = await client.rawQuery(`SELECT id FROM ${table}`)
    assert.isEmpty(rows)
  })

  test('uma consulta lenta num banco são é cancelada, e não continua no servidor', async ({
    assert,
    cleanup,
  }) => {
    const { client } = await singleConnection(cleanup, LIMIT_MS)
    const mark = randomUUID()

    const slow = await elapsed(() => client.rawQuery(`SELECT pg_sleep(30) /* ${mark} */`))

    assert.isNotNull(slow.error)
    assert.isBelow(slow.ms, LIMIT_MS * 4)
    await new Promise((resolve) => setTimeout(resolve, 200))
    const { rows } = await db.rawQuery(
      "SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE ?",
      [`%${mark}%`]
    )
    assert.isEmpty(rows)
    const { alone } = await backendOf(client)
    assert.isTrue(alone)
  })

  test('sem limite, um trabalho longo termina', async ({ assert, cleanup }) => {
    const { client } = await singleConnection(cleanup)
    const long = await elapsed(() => client.rawQuery('SELECT pg_sleep(1.5)'))
    assert.isNull(long.error)
  })
})
