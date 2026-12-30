import { MemoryGuard } from '#services/shared/memory_guard'
import logger from '@adonisjs/core/services/logger'
import { test } from '@japa/runner'

const MINUTE = 60_000

/** Guarda com as duas instâncias simuladas e um relógio que só anda quando pedido. */
function guarded() {
  /** `null`: não responde. */
  const usage: Record<'main' | 'writer', number | null> = { main: 0, writer: 0 }
  let now = 0
  let max = 100
  const probe = (name: keyof typeof usage) => async () => {
    const used = usage[name]
    if (used === null) throw new Error('sem resposta')
    return { used, max }
  }
  const guard = new MemoryGuard({ main: probe('main'), writer: probe('writer') }, () => now)
  return {
    guard,
    withoutLimit: () => (max = 0),
    /** Mede de novo, `after` ms depois, com esta ocupação (%) em cada instância. */
    async at(main: number | null, { writer = 0 as number | null, after = 0 } = {}) {
      Object.assign(usage, { main, writer })
      now += after
      await guard.measure()
      return guard.level
    },
  }
}

test.group('MemoryGuard - níveis', () => {
  test('cada limite muda o nível exatamente nele, pela instância mais cheia', async ({
    assert,
  }) => {
    const steps = [
      [0, 'normal'],
      [69.9, 'normal'],
      [70, 'warning'],
      [79.9, 'warning'],
      [80, 'postpone'],
      [84.9, 'postpone'],
      [85, 'slow'],
      [89.9, 'slow'],
      [90, 'paused'],
      [100, 'paused'],
    ] as const
    for (const [percent, level] of steps) {
      assert.equal(await guarded().at(percent), level, `principal em ${percent}%`)
      assert.equal(await guarded().at(0, { writer: percent }), level, `escritor em ${percent}%`)

      const memory = guarded()
      await memory.at(percent)
      assert.equal(memory.guard.postponing, percent >= 80, `adiar em ${percent}%`)
    }
  })

  test('uma pausa só termina depois de cinco minutos seguidos abaixo de 75%', async ({
    assert,
  }) => {
    const memory = guarded()
    await memory.at(90)

    assert.equal(await memory.at(75, { after: 10 * MINUTE }), 'paused', '75% ainda não conta')
    assert.equal(await memory.at(74), 'paused')
    assert.equal(await memory.at(74, { after: 5 * MINUTE - 1 }), 'paused')
    assert.equal(await memory.at(76, { after: 0 }), 'paused', 'subiu: conta de novo')
    assert.equal(await memory.at(10), 'paused')
    assert.equal(await memory.at(10, { after: 5 * MINUTE - 1 }), 'paused')
    assert.equal(await memory.at(74, { after: 1 }), 'warning')
    assert.equal(await memory.at(69), 'normal')
  })

  test('sem resposta, vale a última medida daquela instância', async ({ assert }) => {
    const memory = guarded()
    assert.equal(await memory.at(null), 'normal', 'nunca respondeu: não há o que conter')
    assert.equal(await memory.at(null, { writer: 90 }), 'paused', 'a outra continua valendo')

    assert.equal(await memory.at(0, { writer: null, after: 10 * MINUTE }), 'paused')
    assert.equal(await memory.at(0, { writer: null, after: 10 * MINUTE }), 'paused')

    assert.equal(await memory.at(0, { writer: 10 }), 'paused', 'respondeu: começa a contar')
    assert.equal(await memory.at(0, { writer: 10, after: 5 * MINUTE }), 'normal')
  })

  test('uma instância sem limite configurado não conta como vazia nem como cheia', async ({
    assert,
  }) => {
    const memory = guarded()
    memory.withoutLimit()
    assert.equal(await memory.at(100), 'normal')
    assert.equal(await memory.at(0), 'normal')
  })

  test('uma instância que não responde é avisada uma vez por queda', async ({
    assert,
    cleanup,
  }) => {
    const original = logger.warn
    const events: string[] = []
    logger.warn = ((entry: { event: string }) => void events.push(entry.event)) as typeof original
    cleanup(() => void (logger.warn = original))
    const memory = guarded()

    for (const used of [null, null, null, 0, null, null]) await memory.at(used)

    assert.deepEqual(events, ['memory_not_measured', 'memory_not_measured'])
  })
})
