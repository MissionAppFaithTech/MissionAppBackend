import { ServiceMonitor } from '#services/shared/service_monitor'
import type { DragonflyVitals } from '#types/services/shared/service_monitor'
import logger from '@adonisjs/core/services/logger'
import { test } from '@japa/runner'

const VITALS: DragonflyVitals = {
  uptimeSeconds: 1_000,
  usedMemory: 10,
  maxMemory: 100,
  evictedKeys: 0,
  refusedWrites: 0,
  connections: 4,
}

type Entry = Record<string, unknown> & { event: string }

test.group('Monitor dos dois Dragonfly (ADR-0051)', (group) => {
  const entries: Entry[] = []
  group.each.setup(() => {
    entries.length = 0
    const original = { warn: logger.warn, error: logger.error, info: logger.info }
    const keep = ((entry: Entry) => void entries.push(entry)) as never
    Object.assign(logger, { warn: keep, error: keep, info: keep })
    return () => void Object.assign(logger, original)
  })
  const events = () => entries.map(({ event }) => event)
  const alerts = () => entries.filter(({ alert }) => alert).map(({ event }) => event)

  /** Um serviço simulado e um relógio que só anda quando pedido. */
  function monitored() {
    let now = 0
    let answer: Partial<DragonflyVitals> | null = {}
    let takes = 1
    const monitor = new ServiceMonitor(
      {
        main: async () => {
          now += takes
          if (!answer) throw new Error('sem resposta')
          return { ...VITALS, uptimeSeconds: VITALS.uptimeSeconds + now / 1_000, ...answer }
        },
      },
      () => now
    )
    return {
      /** Confere `times` vezes, a cada 2 s; `null` é um serviço que não responde. */
      async checks(times: number, next: Partial<DragonflyVitals> | null, latency = 1) {
        answer = next
        takes = latency
        for (let count = 0; count < times; count++) {
          await monitor.check()
          now += 2_000 - latency
        }
      },
    }
  }

  test('uma ou duas falhas não são uma queda', async ({ assert }) => {
    const { checks } = monitored()
    await checks(3, {})
    await checks(2, null)
    await checks(1, {})
    await checks(2, null)
    await checks(3, {})
    assert.deepEqual(events(), [])
  })

  test('três falhas são uma queda, avisada em 10 s, uma vez; três respostas são a volta', async ({
    assert,
  }) => {
    const { checks } = monitored()
    await checks(1, {})
    await checks(3, null)
    assert.deepEqual(events(), ['service_down'])
    assert.deepEqual(alerts(), [])

    await checks(10, null)
    assert.deepEqual(events(), ['service_down', 'service_still_down'])
    assert.deepEqual(alerts(), ['service_still_down'])

    await checks(2, {})
    assert.lengthOf(entries, 2)
    await checks(1, {})
    assert.deepEqual(events(), ['service_down', 'service_still_down', 'service_back'])
    assert.isAbove(entries[2].downForMs as number, 20_000)
  })

  test('uma resposta no meio da queda recomeça a contagem da volta', async ({ assert }) => {
    const { checks } = monitored()
    await checks(3, null)
    await checks(2, {})
    await checks(1, null)
    await checks(2, {})
    assert.notInclude(events(), 'service_back')
  })

  test('um reinício é avisado mesmo que ninguém tenha visto a queda', async ({ assert }) => {
    const { checks } = monitored()
    await checks(5, {})
    await checks(1, { uptimeSeconds: 1 })
    await checks(3, { uptimeSeconds: 3 })
    assert.deepEqual(alerts(), ['service_restarted'])
  })

  test('chaves descartadas e escritas recusadas são avisadas quando aumentam', async ({
    assert,
  }) => {
    const { checks } = monitored()
    await checks(2, { evictedKeys: 7, refusedWrites: 2 })
    assert.deepEqual(events(), [], 'o que já havia não é novidade')
    await checks(2, { evictedKeys: 9, refusedWrites: 2 })
    assert.deepEqual(alerts(), ['service_lost_keys'])
    assert.equal(entries[0].evictedKeys, 2)
    await checks(2, { evictedKeys: 9, refusedWrites: 5 })
    assert.deepEqual(alerts(), ['service_lost_keys', 'service_refused_writes'])
  })

  test('lento por um minuto seguido é avisado uma vez', async ({ assert }) => {
    const { checks } = monitored()
    await checks(25, {}, 150)
    await checks(1, {})
    await checks(25, {}, 150)
    assert.deepEqual(alerts(), [])
    await checks(40, {}, 150)
    assert.deepEqual(alerts(), ['service_slow'])
  })
})
