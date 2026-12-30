import { redisConnection, refreshWriterConnection } from '#config/redis'
import AuthRevocationEvent from '#models/auth_revocation_event'
import AuthSession from '#models/auth_session'
import Missionary from '#models/missionary'
import Post from '#models/post'
import User from '#models/user'
import { EndSessionEpochService } from '#services/auth/end_session_epoch_service'
import { sessionEngine } from '#services/auth/session/session_engine'
import { createActiveMissionary, createActiveSupporter } from '#tests/functional/follower/helpers'
import { proxyFor, startServer } from '#tests/functional/lifecycle/helpers'
import { eventually } from '#tests/helpers/app_process'
import {
  expireAccess,
  newBrowserBinding,
  refreshBody,
  sessionRequest,
  signedLogin,
  siteHeaders,
} from '#tests/helpers/browser_helper'
import { newCandidate } from '#tests/helpers/refresh_writer_helper'
import { newBrowser } from '#tests/helpers/session_engine_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { BROWSER_BINDING_HEADER } from '#utils/browser_binding'
import { refreshDigest } from '#utils/session_secret'
import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'
import { Redis } from 'ioredis'
import type { RedisOptions } from 'ioredis'
import { randomUUID } from 'node:crypto'

type Account = { user: User; password: string }
type Call = { headers?: Record<string, string>; body?: object }

/** Um navegador que fala com um servidor num processo próprio. */
class RemoteBrowser {
  readonly #port: number
  readonly #binding: string

  constructor(port: number, binding = newBrowserBinding()) {
    this.#port = port
    this.#binding = binding
  }

  /** O mesmo navegador diante de outro processo da API. */
  at(port: number): RemoteBrowser {
    return new RemoteBrowser(port, this.#binding)
  }

  async call(method: string, path: string, { headers = {}, body }: Call = {}) {
    const response = await fetch(`http://127.0.0.1:${this.#port}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        [BROWSER_BINDING_HEADER]: this.#binding,
        ...headers,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  /** Cada processo tem a sua chave, e o navegador pergunta ao que vai atendê-lo. */
  async #envelopeKey() {
    const { body } = await this.call('GET', '/security/envelope-key')
    return body.data.envelopeKey
  }

  async signIn({ user, password }: Account) {
    const credentials = { login: user.email, password }
    return this.call(
      'POST',
      '/auth/login',
      await signedLogin(await this.#envelopeKey(), credentials, this.#binding)
    )
  }

  /** Entra e devolve a sessão; falha se o login não responder 200. */
  async open(account: Account): Promise<IssuedSession> {
    const { status, body } = await this.signIn(account)
    if (status !== 200) throw new Error(`login respondeu ${status}: ${JSON.stringify(body)}`)
    return body.data
  }

  /** Assina e cifra as mudanças que só o navegador da sessão pode fazer. */
  async as(issued: IssuedSession, method: string, path: string, body?: object) {
    const request = { method, path: `/api/v1${path}`, body }
    const key = await this.#envelopeKey()
    return this.call(method, path, await sessionRequest(issued, request, this.#binding, key))
  }

  endAll(issued: IssuedSession) {
    return this.as(issued, 'DELETE', '/auth/sessions')
  }

  /** O pedido que troca, confere ou retoma a renovação. */
  renewal(issued: IssuedSession) {
    return { headers: siteHeaders(issued, this.#binding), body: refreshBody(issued) }
  }

  refresh(issued: IssuedSession) {
    return this.call('POST', '/auth/refresh', this.renewal(issued))
  }
}

const STRICT_ROUTES = [
  ['GET', '/account/profile'],
  ['GET', '/auth/session'],
  ['GET', '/viewer/posts'],
  ['GET', '/missionaries/donation-settings'],
  ['PATCH', '/account/profile'],
  ['PATCH', '/missionaries/donation-settings'],
  ['POST', '/posts'],
] as const

/** Todo o conteúdo de um Dragonfly: chaves, valores, filas e eventos. */
async function contentsOf(options: RedisOptions): Promise<string> {
  const redis = new Redis({ ...options, lazyConnect: false, enableOfflineQueue: true })
  const readers: Record<string, (key: string) => Promise<unknown>> = {
    string: (key) => redis.get(key),
    hash: (key) => redis.hgetall(key),
    list: (key) => redis.lrange(key, 0, -1),
    set: (key) => redis.smembers(key),
    zset: (key) => redis.zrange(key, 0, -1),
    stream: (key) => redis.xrange(key, '-', '+'),
  }
  try {
    const found: unknown[] = []
    for await (const keys of redis.scanStream({ count: 500 })) {
      for (const key of keys as string[]) {
        const read = readers[await redis.type(key)]
        if (read) found.push([key, await read(key)])
      }
    }
    return JSON.stringify(found)
  } finally {
    redis.disconnect()
  }
}

/** Sessões entre processos reais da API, com o escritor no ar, parado ou travado. */
test.group('Ciclo de vida - sessões (ADR-0049)', (group) => {
  const userIds: string[] = []

  group.each.timeout(60_000)
  group.each.teardown(async () => {
    await Missionary.query().whereIn('userId', userIds).delete()
    await User.query().whereIn('id', userIds.splice(0)).delete()
  })

  const track = <T extends Account>(account: T): T => {
    userIds.push(account.user.id)
    return account
  }

  test('uma sessão encerrada num processo é recusada na hora por outro, sem o escritor', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('writer', cleanup)
    const [first, second] = [await startServer(cleanup), await startServer(cleanup, env)]
    assert.isTrue(await first.becomes('ready', 200))
    assert.isTrue(await second.becomes('ready', 200))
    const browser = new RemoteBrowser(first.port)
    const elsewhere = browser.at(second.port)
    const issued = await browser.open(track(await createActiveMissionary()))
    const before = await elsewhere.as(issued, 'GET', '/account/profile')
    assert.equal(before.status, 200)
    await proxy.refuse()

    const ended = await browser.endAll(issued)

    assert.equal(ended.status, 204)
    for (const [method, path] of STRICT_ROUTES) {
      const refused = await elsewhere.as(issued, method, path, method === 'GET' ? undefined : {})
      assert.equal(refused.status, 401, `${method} ${path}`)
      assert.equal(refused.body.code, 'E_SESSION_ENDED', `${method} ${path}`)
    }
    const again = await elsewhere.endAll(issued)
    assert.equal(again.status, 401)
  })

  test('com o escritor parado ou travado, quem já entrou continua; entrar e renovar esperam', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('writer', cleanup)
    const { port, health, becomes } = await startServer(cleanup, env)
    assert.isTrue(await becomes('ready', 200))
    const browser = new RemoteBrowser(port)
    const supporter = track(await createActiveSupporter())
    const missionary = track(await createActiveMissionary())
    const reader = await browser.open(supporter)
    const owner = await browser.open(missionary)

    for (const fault of ['refuse', 'freeze'] as const) {
      await proxy[fault]()

      const probe = await health('ready')
      assert.equal(probe?.status, 200, fault)
      assert.equal(probe?.checks?.sessionWriter, 'down', fault)
      const feed = await browser.as(reader, 'GET', '/feed')
      assert.equal(feed.status, 200, fault)
      const settings = await browser.as(owner, 'GET', '/missionaries/donation-settings')
      const pix = await browser.as(owner, 'PATCH', '/missionaries/donation-settings', {
        revision: settings.body.data.donationSettings.revision,
        currentPassword: missionary.password,
        pix: { keyType: 'EMAIL', key: `pix_${fault}@example.com` },
      })
      assert.equal(pix.status, 200, `${fault}: ${JSON.stringify(pix.body)}`)

      const login = await browser.signIn(supporter)
      assert.equal(login.status, 503, fault)
      assert.equal(login.body.code, 'E_AUTH_UNAVAILABLE', fault)
      await proxy.restore()
    }

    // Uma tentativa interrompida pela queda não conta como senha errada
    assert.isTrue(
      await eventually(async () => {
        const response = await browser.signIn(supporter)
        return response.status === 200
      })
    )
    await supporter.user.refresh()
    assert.equal(supporter.user.loginAttempts, 0)
  })

  test('com o PostgreSQL parado ou travado, nada é gravado nem mostrado, e a sessão continua depois', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('postgres', cleanup)
    const { port, becomes } = await startServer(cleanup, { ...env, DB_QUERY_TIMEOUT_MS: '1000' })
    assert.isTrue(await becomes('ready', 200))
    const browser = new RemoteBrowser(port)
    const missionary = track(await createActiveMissionary())
    const reader = await browser.open(track(await createActiveSupporter()))
    const owner = await browser.open(missionary)
    const settings = await browser.as(owner, 'GET', '/missionaries/donation-settings')
    const saved = settings.body.data.donationSettings
    const pix = {
      revision: saved.revision,
      currentPassword: missionary.password,
      pix: { keyType: 'EMAIL', key: 'nao_grava@example.com' },
    }
    const { id: missionaryId } = await Missionary.findByOrFail('userId', missionary.user.id)

    // NOTE: travado, o cliente do teste desiste em 10 s; a API precisa desistir antes
    for (const fault of ['refuse', 'freeze'] as const) {
      await proxy[fault]()

      const answers = {
        'o feed do apoiador': await browser.as(reader, 'GET', '/feed'),
        'os dados da conta': await browser.as(owner, 'GET', '/account/profile'),
        'os dados de doação': await browser.as(owner, 'GET', '/missionaries/donation-settings'),
        'a troca do Pix': await browser.as(owner, 'PATCH', '/missionaries/donation-settings', pix),
        'uma postagem': await browser.as(owner, 'POST', '/posts', { content: 'Não grava' }),
        'a entrada': await browser.signIn(missionary),
        'encerrar todas': await browser.endAll(owner),
      }
      for (const [what, { status, body }] of Object.entries(answers)) {
        assert.isAtLeast(status, 500, `${fault}: ${what} ${JSON.stringify(body)}`)
        assert.notProperty(body, 'data', `${fault}: ${what}`)
      }

      await proxy.restore()
      assert.isTrue(await becomes('ready', 200))
      const after = await browser.as(owner, 'GET', '/missionaries/donation-settings')
      assert.equal(after.status, 200, `${fault}: a sessão continua valendo`)
      assert.deepEqual(after.body.data.donationSettings, saved, fault)
      assert.isEmpty(await Post.query().where({ missionaryId }), fault)
    }
  })

  test('sem o Dragonfly principal, quem já entrou lê, curte e segue normalmente', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('dragonfly', cleanup)
    const { port, becomes } = await startServer(cleanup, env)
    assert.isTrue(await becomes('ready', 200))
    const browser = new RemoteBrowser(port)
    const reader = await browser.open(track(await createActiveSupporter()))
    const { user: author } = track(await createActiveMissionary())
    const { id: missionaryId } = await Missionary.findByOrFail('userId', author.id)
    const slug = randomUUID()
    const post = await Post.create({ missionaryId, content: 'Continua no ar', slug })
    const like = `/posts/${post.id}/like`
    const follow = `/users/${author.id}/follow`

    for (const fault of ['refuse', 'freeze'] as const) {
      await proxy[fault]()

      const pages = await settleAll(
        Array.from({ length: 10 }, () => browser.as(reader, 'GET', '/feed'))
      )
      assert.deepEqual(new Set(pages.map(({ status }) => status)), new Set([200]), fault)

      const start = performance.now()
      const liked = await browser.as(reader, 'POST', like)
      const followed = await browser.as(reader, 'POST', follow)
      assert.isBelow(performance.now() - start, 5_000, `${fault}: a resposta não pode travar`)
      assert.deepEqual([liked.status, liked.body.data.like.likesCount], [200, 1], fault)
      assert.deepEqual([followed.status, followed.body.data.follow.followersCount], [200, 1], fault)
      // Repetir não conta duas vezes
      const again = await browser.as(reader, 'POST', like)
      assert.equal(again.body.data.like.likesCount, 1, fault)

      const unliked = await browser.as(reader, 'DELETE', like)
      const unfollowed = await browser.as(reader, 'DELETE', follow)
      assert.deepEqual([unliked.status, unliked.body.data.like.likesCount], [200, 0], fault)
      assert.deepEqual(
        [unfollowed.status, unfollowed.body.data.follow.followersCount],
        [200, 0],
        fault
      )
      await proxy.restore()
      assert.isTrue(await becomes('ready', 200))
    }
  })

  test('uma renovação recusada antes de chegar ao escritor pode ser repetida', async ({
    assert,
    cleanup,
  }) => {
    const { proxy, env } = await proxyFor('writer', cleanup)
    const { port, becomes } = await startServer(cleanup, env)
    assert.isTrue(await becomes('ready', 200))
    const browser = new RemoteBrowser(port)
    const issued = await browser.open(track(await createActiveSupporter()))
    await expireAccess(issued)

    await proxy.refuse()
    const refused = await browser.refresh(issued)
    assert.equal(refused.status, 503)
    assert.equal(refused.body.code, 'E_AUTH_UNAVAILABLE')

    await proxy.restore()
    assert.isTrue(
      await eventually(async () => {
        const response = await browser.refresh(issued)
        if (response.status !== 200 && response.status !== 503 && response.status !== 429) {
          throw new Error(JSON.stringify(response.body))
        }
        return response.status === 200
      })
    )
  })

  test('o servidor conclui sozinho um incidente que uma queda deixou pela metade', async ({
    assert,
    cleanup,
  }) => {
    const { user } = track(await createActiveSupporter())
    await user.refresh()
    const { sessions, writer } = await sessionEngine()
    const browser = newBrowser()
    const issued = await User.transaction((trx) => sessions.open(user, browser, trx))
    const { sub: userId, fid: familyId, contextId } = issued.session
    // Duas trocas depois, o primeiro segredo volta: o escritor bloqueia a conta, e o
    // processo cai antes de gravar no banco
    const presented = { ...{ userId, familyId, contextId }, ...browser }
    const [first, second] = [refreshDigest(issued.refreshToken)!, newCandidate()]
    await expireAccess(issued)
    await writer.rotate({ ...presented, generation: 0, secretDigest: first }, second)
    await expireAccess(issued)
    await writer.rotate(
      { ...presented, generation: 1, secretDigest: second.secretDigest },
      newCandidate()
    )
    const incident = await writer.rotate(
      { ...presented, generation: 0, secretDigest: first },
      newCandidate()
    )
    assert.equal(incident.kind, 'incident')

    const { becomes } = await startServer(cleanup)
    assert.isTrue(await becomes('ready', 200))

    assert.isTrue(
      await eventually(async () => {
        const event = await AuthRevocationEvent.query().where('userId', user.id).first()
        return Boolean(event?.cleanupAt)
      }, 30_000)
    )
    const session = await AuthSession.findOrFail(familyId)
    assert.isNotNull(session.revokedAt)
    const event = await AuthRevocationEvent.findByOrFail('userId', user.id)
    assert.equal(event.reason, 'RECOVERED')
  })

  test('trocar a época fecha feed, rotas estritas e renovação em todas as réplicas, e nada antigo volta', async ({
    assert,
    cleanup,
  }) => {
    const epoch = `prova-${randomUUID().slice(0, 8)}`
    const start = async (REFRESH_WRITER_EPOCH: string) => {
      const servers = [
        await startServer(cleanup, { REFRESH_WRITER_EPOCH }),
        await startServer(cleanup, { REFRESH_WRITER_EPOCH }),
      ]
      for (const { becomes } of servers) assert.isTrue(await becomes('ready', 200))
      return servers
    }
    const before = await start(`${epoch}-1`)
    const account = track(await createActiveSupporter())
    const browser = new RemoteBrowser(before[0].port)
    const idle = await browser.open(account)
    // Uma sessão por rota: o limite de renovações é de cada uma
    const renewals = [
      ['/auth/refresh', await browser.open(account)],
      ['/auth/refresh/check', await browser.open(account)],
      ['/auth/refresh/resume', await browser.open(account)],
    ] as const
    const working = await browser.at(before[1].port).as(idle, 'GET', '/feed')
    assert.equal(working.status, 200)
    const current = await browser.call('POST', '/auth/refresh/check', browser.renewal(idle))
    assert.equal(current.status, 200, 'antes, o mesmo pedido era aceito')

    // O guia: parar todas as réplicas e subir todas com outra época
    for (const { app } of before) await app.stop()
    const after = await start(`${epoch}-2`)

    for (const { port } of after) {
      const old = browser.at(port)
      for (const path of ['/feed', '/account/profile', '/auth/session']) {
        const refused = await old.as(idle, 'GET', path)
        assert.equal(refused.status, 401, path)
      }
      for (const [path, session] of renewals) {
        const refused = await old.call('POST', path, old.renewal(session))
        assert.equal(refused.status, 401, `${path}: ${JSON.stringify(refused.body)}`)
        assert.notProperty(refused.body, 'data', path)
      }
      const open = await old.call('GET', '/posts')
      assert.equal(open.status, 200, 'o conteúdo público continua')
    }

    const recorded = await new EndSessionEpochService().execute(`${epoch}-1`)
    assert.equal(recorded, 1 + renewals.length)
    const again = await browser.at(after[0].port).open(account)
    const reopened = await browser.at(after[1].port).as(again, 'GET', '/feed')
    assert.equal(reopened.status, 200, 'quem entra de novo usa as duas réplicas')
    const oldTab = await browser.at(after[1].port).as(idle, 'GET', '/feed')
    assert.equal(oldTab.status, 401, 'a aba antiga continua recusada')
  })

  test('nenhum token, segredo ou senha aparece nos logs, nas filas ou no escritor', async ({
    assert,
    cleanup,
  }) => {
    const { app, port, becomes } = await startServer(cleanup, { LOG_LEVEL: 'trace' })
    assert.isTrue(await becomes('ready', 200))
    const browser = new RemoteBrowser(port)
    const account = track(await createActiveMissionary())
    const first = await browser.open(account)
    await expireAccess(first)

    const renewed = await browser.refresh(first)
    assert.equal(renewed.status, 200)
    const second = renewed.body.data as IssuedSession
    const writerInUse = await contentsOf(refreshWriterConnection)
    const nextPassword = `${account.password}nova`
    const change = await browser.as(second, 'PATCH', '/account/password', {
      currentPassword: `${account.password}x`,
      newPassword: nextPassword,
      newPasswordConfirmation: nextPassword,
    })
    assert.equal(change.status, 422)
    // O segredo já usado: incidente, auditoria e avisos
    await expireAccess(first)
    const reused = await browser.refresh(first)
    assert.equal(reused.body.code, 'E_REFRESH_REUSED')
    const refused = await browser.as(second, 'GET', '/account/profile')
    assert.equal(refused.status, 401)

    const places = {
      logs: app.output,
      filas: await contentsOf(redisConnection),
      escritor: writerInUse + (await contentsOf(refreshWriterConnection)),
    }
    // A leitura vê mesmo o conteúdo: a sessão em uso está no escritor
    assert.include(writerInUse, second.session.contextId)
    assert.isNotEmpty(places.logs)
    const secrets = [first, second].flatMap((issued) => [
      issued.accessToken,
      issued.accessToken.split('.')[2],
      issued.refreshToken,
    ])
    for (const [place, contents] of Object.entries(places)) {
      for (const secret of [...secrets, account.password, nextPassword]) {
        assert.isFalse(contents.includes(secret), `segredo encontrado em: ${place}`)
      }
    }
  }).timeout(60_000)
})
