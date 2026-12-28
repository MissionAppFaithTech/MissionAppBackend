import { closeGracefully } from '#utils/close_gracefully'
import type { ClosableResource } from '#utils/close_gracefully'
import { test } from '@japa/runner'
import { setTimeout as delay } from 'node:timers/promises'

function resource(
  name: string,
  events: string[],
  close: () => Promise<unknown> = async () => {},
  abort: () => unknown = () => {}
): ClosableResource {
  return {
    name,
    close: async () => {
      events.push(`${name}:close`)
      await close()
      events.push(`${name}:closed`)
    },
    abort: () => {
      events.push(`${name}:abort`)
      return abort()
    },
  }
}

function recordingLogger() {
  const warnings: string[] = []
  return { warnings, warn: (_data: unknown, message?: string) => warnings.push(message ?? '') }
}

const fails = async () => {
  throw new Error('quit falhou')
}
const never = () => new Promise<void>(() => {})

test.group('closeGracefully', () => {
  test('uma etapa só começa quando a anterior terminou', async ({ assert }) => {
    const events: string[] = []
    const logger = recordingLogger()

    await closeGracefully({
      steps: [
        [resource('worker', events, () => delay(15))],
        [resource('a', events), resource('b', events)],
      ],
      logger,
    })

    assert.deepEqual(events.slice(0, 2), ['worker:close', 'worker:closed'])
    assert.includeMembers(events, ['a:closed', 'b:closed'])
    assert.isEmpty(logger.warnings)
  })

  test('a falha de um corta só a conexão dele e não interrompe os outros', async ({ assert }) => {
    const events: string[] = []
    const logger = recordingLogger()

    await closeGracefully({
      steps: [
        [resource('worker', events, fails)],
        [resource('a', events, fails), resource('b', events, () => delay(15))],
      ],
      logger,
    })

    assert.includeMembers(events, ['worker:abort', 'a:abort', 'b:closed'])
    assert.notInclude(events, 'b:abort')
    assert.lengthOf(logger.warnings, 2)
  })

  test('um erro síncrono ao fechar também não escapa', async ({ assert }) => {
    const events: string[] = []
    const broken: ClosableResource = {
      name: 'quebrado',
      close: () => {
        throw new Error('síncrono')
      },
      abort: () => {
        throw new Error('também')
      },
    }

    await closeGracefully({
      steps: [[broken], [resource('a', events)]],
      logger: recordingLogger(),
    })

    assert.include(events, 'a:closed')
  })

  test('passado o prazo, corta todas as conexões e devolve o controle', async ({ assert }) => {
    const events: string[] = []
    const logger = recordingLogger()
    const startedAt = Date.now()

    await closeGracefully({
      steps: [[resource('worker', events, never, never)], [resource('a', events)]],
      logger,
      timeoutMs: 20,
    })

    assert.isBelow(Date.now() - startedAt, 1000)
    assert.includeMembers(events, ['worker:abort', 'a:abort'])
    assert.lengthOf(logger.warnings, 1)
  })

  test('sem recursos, termina na hora', async ({ assert }) => {
    const logger = recordingLogger()
    await closeGracefully({ steps: [], logger })
    assert.isEmpty(logger.warnings)
  })
})
