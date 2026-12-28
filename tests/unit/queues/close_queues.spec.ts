import { closeQueues } from '#queues/close_queues'
import { test } from '@japa/runner'

function fakeQueue(name: string, events: string[], close: () => Promise<void> = async () => {}) {
  return {
    name,
    close: async () => {
      events.push(`${name}:close`)
      await close()
      events.push(`${name}:closed`)
    },
    disconnect: async () => {
      events.push(`${name}:disconnect`)
    },
  }
}

const never = () => new Promise<void>(() => {})
const silent = { warn: () => {} }

test.group('closeQueues', () => {
  test('espera o worker terminar antes de fechar as filas', async ({ assert }) => {
    const events: string[] = []

    await closeQueues({
      worker: fakeQueue('worker', events),
      queues: [fakeQueue('a', events), fakeQueue('b', events)],
      logger: silent,
    })

    assert.deepEqual(events.slice(0, 2), ['worker:close', 'worker:closed'])
    assert.includeMembers(events, ['a:closed', 'b:closed'])
    assert.notInclude(events.join(), 'disconnect')
  })

  test('a falha de um não impede nem interrompe o fechamento dos outros', async ({ assert }) => {
    const events: string[] = []
    const fails = async () => {
      throw new Error('quit falhou')
    }
    const slow = () => new Promise<void>((resolve) => setTimeout(resolve, 30))

    await closeQueues({
      worker: fakeQueue('worker', events, fails),
      queues: [fakeQueue('a', events, fails), fakeQueue('b', events, slow)],
      logger: silent,
    })

    assert.include(events, 'b:closed')
  })

  test('corta as conexões quando o fechamento passa do prazo', async ({ assert }) => {
    const events: string[] = []

    await closeQueues({
      worker: fakeQueue('worker', events, never),
      queues: [fakeQueue('a', events)],
      logger: silent,
      timeoutMs: 20,
    })

    assert.includeMembers(events, ['worker:disconnect', 'a:disconnect'])
  })
})
