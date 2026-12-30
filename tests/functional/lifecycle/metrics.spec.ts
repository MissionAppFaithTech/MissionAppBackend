import { emailQueue } from '#queues/email_queue'
import { proxyFor, startServer } from '#tests/functional/lifecycle/helpers'
import { eventually } from '#tests/helpers/app_process'
import { WELCOME_EMAIL_JOB_NAME } from '#constants/welcome_email'
import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'

type Cleanup = (callback: () => Promise<void>) => void

/** Um servidor com as medidas ligadas, e a leitura delas como o Prometheus faz. */
async function measuredServer(cleanup: Cleanup, env: Record<string, string> = {}) {
  const token = randomBytes(24).toString('hex')
  const server = await startServer(cleanup, { ...env, METRICS_TOKEN: token })
  const address = `http://127.0.0.1:${server.port}`

  const ask = (authorization?: string) =>
    fetch(`${address}/metrics`, { headers: authorization ? { authorization } : {} })
  const text = async () => {
    const response = await ask(`Bearer ${token}`)
    return response.text()
  }
  /** O valor de uma medida, como `nome{rotulo="x"}`. */
  const value = async (name: string) => {
    const body = await text()
    const line = body.split('\n').find((candidate) => candidate.startsWith(`${name} `))
    return line === undefined ? undefined : Number(line.slice(name.length + 1))
  }
  const becomesValue = (name: string, expected: number) =>
    eventually(async () => (await value(name)) === expected, 20_000)
  return { ...server, address, token, ask, text, value, becomesValue }
}

/** Medidas para o Prometheus (ADR-0055), em processos reais. */
test.group('Ciclo de vida - medidas', (group) => {
  group.each.timeout(60_000)

  test('só quem tem o segredo lê as medidas, e sem ele configurado elas não existem', async ({
    assert,
    cleanup,
  }) => {
    const { ask, token, becomes } = await measuredServer(cleanup)
    assert.isTrue(await becomes('ready', 200))

    for (const wrong of [undefined, 'Bearer errado', token]) {
      const refused = await ask(wrong)
      assert.equal(refused.status, 404)
    }
    const allowed = await ask(`Bearer ${token}`)
    assert.equal(allowed.status, 200)
    assert.match(allowed.headers.get('content-type')!, /^text\/plain; version=0\.0\.4/)

    const closed = await startServer(cleanup, { METRICS_TOKEN: '' })
    assert.isTrue(await closed.becomes('ready', 200))
    const answer = await fetch(`http://127.0.0.1:${closed.port}/metrics`, {
      headers: { authorization: 'Bearer ' },
    })
    assert.equal(answer.status, 404)
  })

  test('mostra cada serviço, e quando um para e volta', async ({ assert, cleanup }) => {
    const postgres = await proxyFor('postgres', cleanup)
    const dragonfly = await proxyFor('dragonfly', cleanup)
    const writer = await proxyFor('writer', cleanup)
    const { becomes, becomesValue, value } = await measuredServer(cleanup, {
      ...postgres.env,
      ...dragonfly.env,
      ...writer.env,
    })
    assert.isTrue(await becomes('ready', 200))
    const faults = { database: postgres, main: dragonfly, sessionWriter: writer }

    for (const service of [...Object.keys(faults), 'kms']) {
      assert.isTrue(await becomesValue(`missionapp_service_up{service="${service}"}`, 1), service)
    }
    for (const [service, { proxy }] of Object.entries(faults)) {
      const name = `missionapp_service_up{service="${service}"}`
      await proxy.refuse()
      assert.isTrue(await becomesValue(name, 0), `${service} parado`)
      await proxy.restore()
      assert.isTrue(await becomesValue(name, 1), `${service} de volta`)
    }
    assert.equal(await value('missionapp_service_up{service="kms"}'), 1)
  })

  test('mostra a memória e o tempo no ar de cada Dragonfly', async ({ assert, cleanup }) => {
    const { becomes, value } = await measuredServer(cleanup)
    assert.isTrue(await becomes('ready', 200))

    for (const service of ['main', 'sessionWriter']) {
      const of = (name: string) => value(`missionapp_dragonfly_${name}{service="${service}"}`)
      assert.isTrue(await eventually(async () => ((await of('uptime_seconds')) ?? 0) > 0))
      assert.isAbove((await of('memory_used_bytes'))!, 0)
      assert.isAbove((await of('memory_max_bytes'))!, (await of('memory_used_bytes'))!)
      assert.isBelow((await of('latency_seconds'))!, 1)
      assert.isNumber(await of('evicted_keys_total'))
      assert.isNumber(await of('refused_writes_total'))
    }
  })

  test('conta as respostas por tipo, sem as sondas', async ({ assert, cleanup }) => {
    const { address, becomes, text, value } = await measuredServer(cleanup)
    assert.isTrue(await becomes('ready', 200))
    const count = async (type: string) =>
      (await value(`missionapp_http_responses_total{class="${type}"}`)) ?? 0
    const before = { ok: await count('2xx'), refused: await count('4xx') }

    await fetch(`${address}/health/ready`)
    await fetch(`${address}/api/v1/posts`)
    await fetch(`${address}/api/v1/nao-existe-${randomUUID()}`)

    assert.equal(await count('2xx'), before.ok + 1)
    assert.equal(await count('4xx'), before.refused + 1)
    assert.equal(await count('5xx'), 0)
    assert.notMatch(await text(), /nao-existe|posts/, 'nenhum endereço aparece nas medidas')
  })

  test('mostra há quanto tempo o e-mail mais antigo espera na fila', async ({
    assert,
    cleanup,
  }) => {
    // Mais antigo que qualquer sobra de outro teste na mesma fila
    const tenYears = 10 * 365 * 86_400
    const job = await emailQueue.add(
      WELCOME_EMAIL_JOB_NAME,
      { sealed: 'não será aberto' } as never,
      { timestamp: Date.now() - tenYears * 1000, delay: 10_000_000 }
    )
    cleanup(async () => void (await emailQueue.remove(job.id!)))
    const { becomes, value } = await measuredServer(cleanup)
    assert.isTrue(await becomes('ready', 200))

    const delay = await value('missionapp_email_delay_seconds')

    assert.closeTo(delay!, tenYears, 100)
  })
})
