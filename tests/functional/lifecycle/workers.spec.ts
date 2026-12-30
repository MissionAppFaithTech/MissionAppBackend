import { bullMQConnection } from '#config/redis'
import { WORKER_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import { queueResource } from '#queues/queue_resource'
import {
  eachCase,
  proxyFor,
  startWorker,
  unreachableKms,
} from '#tests/functional/lifecycle/helpers'
import { STOP_GRACE_MS, eventually } from '#tests/helpers/app_process'
import { closeGracefully } from '#utils/close_gracefully'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { Queue, Worker } from 'bullmq'
import { setTimeout as delay } from 'node:timers/promises'
import { v7 as uuidv7 } from 'uuid'

const COMMANDS = [
  'queue:workers',
  'queue:counters-sync',
  'queue:auth-cleanup',
  'queue:media-assets-cleanup',
  'queue:security-notifications',
] as const

/** Início e fim dos workers BullMQ em processos reais. */
test.group('Ciclo de vida - workers', (group) => {
  group.each.timeout(60_000)

  test('encerram com sucesso e dentro do prazo com o Dragonfly no ar, parado ou travado', async ({
    assert,
  }) => {
    const cases = COMMANDS.flatMap((command) =>
      (['restore', 'refuse', 'freeze'] as const).map((fault) => ({ command, fault }))
    )
    const nameOf = ({ command, fault }: (typeof cases)[number]) => `${command} ${fault}`

    await eachCase(cases, nameOf, async ({ command, fault }, cleanup) => {
      const { proxy, env } = await proxyFor('dragonfly', cleanup)
      const { app, listening } = startWorker(command, cleanup, env)
      assert.isTrue(await listening(), app.output.slice(-1500))

      if (fault !== 'restore') await proxy[fault]()
      const stopped = await app.stop()

      assert.equal(stopped.code, 0, app.output.slice(-1500))
      assert.isBelow(stopped.ms, STOP_GRACE_MS)
    })
  })

  test('esperam o Dragonfly e começam a trabalhar quando ele volta', async ({ assert }) => {
    await eachCase(COMMANDS, String, async (command, cleanup) => {
      const { proxy, env } = await proxyFor('dragonfly', cleanup)
      await proxy.refuse()
      const { app, listening } = startWorker(command, cleanup, env)
      await app.prints('ECONNREFUSED')
      assert.isTrue(app.running, app.output.slice(-1500))

      await proxy.restore()
      assert.isTrue(await listening(), app.output.slice(-1500))
      const stopped = await app.stop()
      assert.equal(stopped.code, 0)
    })
  })

  test('podem ser encerrados enquanto ainda esperam o Dragonfly', async ({ assert }) => {
    await eachCase(COMMANDS, String, async (command, cleanup) => {
      const { proxy, env } = await proxyFor('dragonfly', cleanup)
      await proxy.refuse()
      const { app } = startWorker(command, cleanup, env)
      await app.prints('ECONNREFUSED')

      const stopped = await app.stop()

      assert.isNotNull(stopped.code ?? stopped.signal, app.output.slice(-1500))
      assert.isBelow(stopped.ms, STOP_GRACE_MS)
    })
  })

  test('as limpezas agendadas fazem o trabalho e não deixam o job no Dragonfly', async ({
    assert,
  }) => {
    const cases = [
      { command: 'queue:auth-cleanup', name: 'auth-cleanup', done: 'removidos: ' },
      { command: 'queue:media-assets-cleanup', name: 'media-assets-cleanup', done: 'removidos: ' },
    ]
    await eachCase(
      cases,
      ({ name }) => name,
      async ({ command, name, done }, cleanup) => {
        const queue = new Queue(name, { connection: bullMQConnection })
        cleanup(() => queue.close())
        const { app, listening } = startWorker(command, cleanup)
        assert.isTrue(await listening(), app.output.slice(-1500))

        // O mesmo job que o agendamento cria, sem esperar a madrugada
        const [scheduler] = await queue.getJobSchedulers()
        const { opts } = scheduler.template!
        const job = await queue.add(scheduler.name, {}, opts)

        assert.isTrue(await app.prints(done), app.output.slice(-1500))
        const removed = async () => (await queue.getJob(job.id!)) === undefined
        assert.isTrue(await eventually(removed), 'o job terminado continua guardado')
      }
    )
  })

  test('encerram com o PostgreSQL travado', async ({ assert }) => {
    const commands = ['queue:counters-sync', 'queue:security-notifications'] as const

    await eachCase(commands, String, async (command, cleanup) => {
      const { proxy, env } = await proxyFor('postgres', cleanup)
      const { app, listening } = startWorker(command, cleanup, env)
      assert.isTrue(await listening(), app.output.slice(-1500))

      await proxy.freeze()
      const stopped = await app.stop()

      // O limite da consulta é maior que o de encerrar: vale o do processo
      assert.isNotNull(stopped.code, 'o processo precisa terminar sozinho')
      assert.isBelow(stopped.ms, STOP_GRACE_MS)
    })
  })

  test('um job desiste no prazo quando o PostgreSQL trava e o próximo funciona quando ele volta', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('postgres', cleanup)
    const queue = new Queue('auth-cleanup', { connection: bullMQConnection })
    cleanup(() => queue.close())
    const { app, listening } = startWorker('queue:auth-cleanup', cleanup, {
      ...env,
      DB_WORKER_QUERY_TIMEOUT_MS: '1000',
    })
    assert.isTrue(await listening(), app.output.slice(-1500))
    const [scheduler] = await queue.getJobSchedulers()
    const run = async () => {
      const job = await queue.add(scheduler.name, {}, { attempts: 1 })
      cleanup(async () => void (await queue.remove(job.id!)))
      return job
    }
    const first = await run()
    assert.isTrue(await eventually(() => first.isCompleted()), app.output.slice(-1500))

    await proxy.freeze()
    const stuck = await run()
    assert.isTrue(await eventually(() => stuck.isFailed()), app.output.slice(-1500))

    // A rede volta com a conexão antiga: ela não pode atender o próximo job
    proxy.thaw()
    const next = await run()
    assert.isTrue(await eventually(() => next.isCompleted()), app.output.slice(-1500))
  })

  test('uma migration presa numa trava termina com erro no prazo', async ({ assert, cleanup }) => {
    const holder = await db.transaction()
    cleanup(async () => void (await holder.rollback()))
    await holder.rawQuery('LOCK TABLE adonis_schema IN ACCESS EXCLUSIVE MODE')
    const { app } = startWorker('migration:status', cleanup, {
      DB_COMMAND_QUERY_TIMEOUT_MS: '1000',
    })

    const { code } = await app.exit(20_000)

    assert.isNotNull(code, 'o comando precisa terminar sozinho')
    assert.notEqual(code, 0)
  })

  test('não ficam no ar quando o boot falha', async ({ assert }) => {
    await eachCase(COMMANDS, String, async (command, cleanup) => {
      const { app } = startWorker(command, cleanup, await unreachableKms())

      const { code } = await app.exit(25_000)

      assert.isNotNull(code, 'o processo precisa terminar sozinho')
      assert.notEqual(code, 0)
    })
  })

  test('o job em andamento termina antes de o worker encerrar', async ({ assert, cleanup }) => {
    const name = `lifecycle-${uuidv7()}`
    const events: string[] = []
    const queue = new Queue(name, { connection: bullMQConnection })
    cleanup(async () => {
      await queue.obliterate({ force: true })
      await queue.close()
    })
    const worker = new Worker(
      name,
      async () => {
        events.push('começou')
        await delay(400)
        events.push('terminou')
      },
      { connection: bullMQConnection }
    )
    await queue.add('job', {})
    await eventually(() => events.includes('começou'))

    await closeGracefully({
      steps: [[queueResource(worker)]],
      logger,
      timeoutMs: WORKER_CLOSE_TIMEOUT_MS,
    })

    assert.deepEqual(events, ['começou', 'terminou'])
  })
})
