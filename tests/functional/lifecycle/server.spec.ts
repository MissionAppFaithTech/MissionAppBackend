import { STOP_GRACE_MS } from '#tests/helpers/app_process'
import {
  eachCase,
  proxyFor,
  startServer,
  unreachableKms,
} from '#tests/functional/lifecycle/helpers'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const CRITICAL = [{ dependency: 'postgres', check: 'database' }] as const

/** Sem um Dragonfly, param só o que é assinado ou a entrada (ADR-0051). */
const OPTIONAL = ['dragonfly', 'writer', 'elasticsearch', 'storage'] as const

const byDependency = ({ dependency }: { dependency: string }) => dependency

/**
 * Início e fim do servidor HTTP em processos reais, com cada serviço fora do ar
 * (conexão recusada) ou travado (aceita e não responde).
 */
test.group('Ciclo de vida - servidor HTTP', (group) => {
  group.each.timeout(60_000)

  test('sobe, responde às sondas e encerra com sucesso no SIGTERM', async ({ assert, cleanup }) => {
    const { app, health, becomes } = await startServer(cleanup)

    assert.isTrue(await becomes('ready', 200))
    assert.deepEqual(await health('ready'), {
      status: 200,
      functions: { publicPages: 'up', reading: 'up', signedOperations: 'up', signIn: 'up' },
      checks: { database: 'up', redis: 'up', kms: 'up', sessionWriter: 'up', recoveryKeys: 'up' },
    })

    const stopped = await app.stop()
    assert.equal(stopped.code, 0)
    assert.isNull(await health('live'))
  })

  test('termina de responder o pedido em andamento antes de encerrar', async ({
    assert,
    cleanup,
  }) => {
    const { app, port, becomes } = await startServer(cleanup)
    assert.isTrue(await becomes('live', 200))
    const body = JSON.stringify({ login: 'ninguem@example.com' })
    const socket = connect(port, '127.0.0.1')
    cleanup(async () => void socket.destroy())
    let response = ''
    socket.on('data', (chunk: Buffer) => {
      response += chunk.toString()
    })

    // O pedido fica pela metade enquanto o SIGTERM chega
    socket.write(
      'POST /api/v1/auth/forgot-password HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n' +
        `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`
    )
    await delay(300)
    const stopping = app.stop()
    await delay(300)
    socket.write(body.slice(5))
    const stopped = await stopping

    assert.equal(response.split('\r\n')[0], 'HTTP/1.1 200 OK')
    assert.equal(stopped.code, 0)
  })

  test('dois SIGTERM seguidos encerram uma vez só, com sucesso', async ({ assert, cleanup }) => {
    const { app, becomes } = await startServer(cleanup)
    assert.isTrue(await becomes('live', 200))

    app.signal('SIGTERM')
    const stopped = await app.stop()

    assert.equal(stopped.code, 0)
  })

  test('um serviço essencial cai com o servidor no ar: a sonda avisa e ele se recupera sozinho', async ({
    assert,
  }) => {
    await eachCase(CRITICAL, byDependency, async ({ dependency, check }, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      const { app, health, becomes } = await startServer(cleanup, env)
      assert.isTrue(await becomes('ready', 200))

      await proxy.refuse()
      const down = await health('ready')
      assert.equal(down?.status, 503)
      assert.equal(down?.checks?.[check], 'down')
      const alive = await health('live')
      assert.equal(alive?.status, 200, 'o processo continua vivo')

      await proxy.restore()
      assert.isTrue(await becomes('ready', 200))
      assert.isTrue(app.running)
      const stopped = await app.stop()
      assert.equal(stopped.code, 0)
    })
  })

  test('um serviço essencial trava: a sonda responde 503 a tempo', async ({ assert }) => {
    await eachCase(CRITICAL, byDependency, async ({ dependency, check }, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      const { health, becomes } = await startServer(cleanup, env)
      assert.isTrue(await becomes('ready', 200))

      await proxy.freeze()
      // NOTE: a primeira sonda usa a conexão que já existia; as seguintes precisam abrir outra
      for (const attempt of ['primeira', 'segunda', 'terceira']) {
        const frozen = await health('ready')
        assert.equal(frozen?.status, 503, `${attempt} sonda`)
        assert.equal(frozen?.checks?.[check], 'down', `${attempt} sonda`)
      }

      await proxy.restore()
      assert.isTrue(await becomes('ready', 200))
    })
  })

  test('sem o Dragonfly principal a réplica segue no ar, e avisa o que parou', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('dragonfly', cleanup)
    const { health, becomes } = await startServer(cleanup, env)
    assert.isTrue(await becomes('ready', 200))

    for (const fault of ['refuse', 'freeze'] as const) {
      await proxy[fault]()
      const probe = await health('ready')
      assert.equal(probe?.status, 200, fault)
      assert.equal(probe?.checks?.redis, 'down', fault)
      assert.deepEqual(
        probe?.functions,
        { publicPages: 'up', reading: 'up', signedOperations: 'down', signIn: 'down' },
        fault
      )
    }
  })

  test('avisa no log a queda de cada Dragonfly, e a volta', async ({ assert }) => {
    await eachCase(['dragonfly', 'writer'] as const, String, async (dependency, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      const { app, becomes } = await startServer(cleanup, env)
      assert.isTrue(await becomes('ready', 200))
      assert.notInclude(app.output, 'service_')

      await proxy.refuse()
      assert.isTrue(await app.prints('service_down', 10_000))
      assert.isTrue(await app.prints('service_still_down', 15_000))
      await proxy.restore()
      assert.isTrue(await app.prints('service_back', 15_000))
      // A mesma instância continua no ar: a rede caiu, e ninguém precisa entrar de novo
      assert.notInclude(app.output, 'service_restarted')
      const stopped = await app.stop()
      assert.equal(stopped.code, 0)
    })
  })

  test('encerra dentro do prazo com qualquer serviço parado ou travado', async ({ assert }) => {
    const cases = [...CRITICAL.map(({ dependency }) => dependency), ...OPTIONAL].flatMap(
      (dependency) => (['refuse', 'freeze'] as const).map((fault) => ({ dependency, fault }))
    )
    const nameOf = ({ dependency, fault }: (typeof cases)[number]) => `${dependency} ${fault}`

    await eachCase(cases, nameOf, async ({ dependency, fault }, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      const { app, health, becomes } = await startServer(cleanup, env)
      assert.isTrue(await becomes('ready', 200))

      await proxy[fault]()
      // Uma sonda em andamento deixa trabalho pendente, como na vida real
      void health('ready')
      const stopped = await app.stop()

      assert.isNotNull(stopped.code, 'o processo precisa terminar sozinho')
      assert.isBelow(stopped.ms, STOP_GRACE_MS)
      // Só o banco travado gasta o prazo inteiro: o Lucid não tem como desistir dele
      if (dependency !== 'postgres' || fault !== 'freeze') assert.equal(stopped.code, 0)
    })
  })

  test('sobe sem um serviço essencial e fica pronto quando ele volta', async ({ assert }) => {
    await eachCase(CRITICAL, byDependency, async ({ dependency, check }, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      await proxy.refuse()
      const { app, health, becomes } = await startServer(cleanup, env)

      assert.isTrue(await becomes('live', 200))
      assert.isTrue(app.running, app.output.slice(-1500))
      const starting = await health('ready')
      assert.equal(starting?.status, 503)
      assert.equal(starting?.checks?.[check], 'down')

      await proxy.restore()
      assert.isTrue(await becomes('ready', 200))
    })
  })

  test('sobe e fica pronto sem os serviços que não são essenciais', async ({ assert }) => {
    await eachCase(OPTIONAL, String, async (dependency, cleanup) => {
      const { proxy, env } = await proxyFor(dependency, cleanup)
      await proxy.refuse()
      const { app, becomes } = await startServer(cleanup, env)

      assert.isTrue(await becomes('ready', 200))
      assert.isTrue(app.running)
      const stopped = await app.stop()
      assert.equal(stopped.code, 0)
    })
  })

  test('não sobe sem o KMS: encerra com erro em vez de ficar no ar', async ({
    assert,
    cleanup,
  }) => {
    const { app } = await startServer(cleanup, await unreachableKms())

    const { code } = await app.exit(25_000)

    assert.isNotNull(code)
    assert.notEqual(code, 0)
  })

  test('não sobe sem as chaves de sessão, nem com uma chave fraca', async ({ assert }) => {
    const weak = randomBytes(8).toString('base64url')
    const long = randomBytes(64).toString('base64url')
    const sharedBytes = randomBytes(32)
    const shared = sharedBytes.toString('base64url')
    const signing = JSON.stringify({ k1: shared })
    const invalid: Record<string, string>[] = [
      { JWT_KEYS_JSON: '' },
      { JWT_KEYS_JSON: JSON.stringify({ k1: weak }), JWT_ACTIVE_KID: 'k1' },
      { JWT_ACTIVE_KID: weak },
      { REFRESH_ROUTING_KEY: weak },
      { REFRESH_WRITER_EPOCH: '' },
      { REFRESH_RECOVERY_KEYS_JSON: '' },
      { REFRESH_RECOVERY_KEYS_JSON: JSON.stringify({ r1: long }) },
      // A mesma chave em duas finalidades, mesmo escrita de outra forma
      { REFRESH_RECOVERY_KEYS_JSON: JSON.stringify({ r1: shared }), JWT_KEYS_JSON: signing },
      { REFRESH_ROUTING_KEY: sharedBytes.toString('hex'), JWT_KEYS_JSON: signing },
    ]

    await eachCase(invalid, JSON.stringify, async (settings, cleanup) => {
      const { app } = await startServer(cleanup, settings)

      const { code } = await app.exit(25_000)

      assert.isNotNull(code, app.output.slice(-1500))
      assert.notEqual(code, 0)
    })
  })

  test('uma réplica com outra chave de recuperação sai do tráfego; as outras continuam', async ({
    assert,
    cleanup,
  }) => {
    const REFRESH_WRITER_EPOCH = `prova-${randomBytes(4).toString('hex')}`
    const other = JSON.stringify({ r1: randomBytes(32).toString('base64url') })
    const first = await startServer(cleanup, { REFRESH_WRITER_EPOCH })
    assert.isTrue(await first.becomes('ready', 200))

    const wrong = await startServer(cleanup, {
      REFRESH_WRITER_EPOCH,
      REFRESH_RECOVERY_KEYS_JSON: other,
    })
    assert.isTrue(await wrong.becomes('ready', 503))
    assert.containsSubset(await wrong.health('ready'), { checks: { recoveryKeys: 'down' } })

    const same = await startServer(cleanup, { REFRESH_WRITER_EPOCH })
    assert.isTrue(await same.becomes('ready', 200))
    assert.containsSubset(await first.health('ready'), { status: 200 })
  })

  test('porta ocupada: encerra com erro', async ({ assert, cleanup }) => {
    const occupied = createServer().listen(0, '127.0.0.1')
    await once(occupied, 'listening')
    cleanup(async () => void occupied.close())
    const address = occupied.address()
    const { app } = await startServer(cleanup, {
      PORT: String(typeof address === 'object' ? address?.port : ''),
    })

    const { code } = await app.exit(25_000)

    assert.isNotNull(code, app.output.slice(-1500))
    assert.notEqual(code, 0)
  })

  test('configuração inválida: encerra com erro', async ({ assert, cleanup }) => {
    const { app } = await startServer(cleanup, { DB_PORT: 'não é um número' })

    const { code } = await app.exit(25_000)

    assert.isNotNull(code)
    assert.notEqual(code, 0)
  })
})
