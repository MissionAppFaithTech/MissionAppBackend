import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import Like from '#models/like'
import Missionary from '#models/missionary'
import Post from '#models/post'
import User from '#models/user'
import { SessionAuthority } from '#services/auth/session/session_authority'
import { sessionEngine } from '#services/auth/session/session_engine'
import { createTestUser } from '#tests/functional/auth/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { clearRateLimits } from '#tests/functional/rate_limit/helpers'
import { newBrowserBinding } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { BROWSER_BINDING_HEADER, SESSION_CONTEXT_HEADER } from '#utils/browser_binding'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'
import { readFile, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const POLICIES = ['public', 'jwtLocal', 'strictRead', 'strictWrite', 'lifecycle']
const READS = new Set(['GET', 'HEAD'])

type DeclaredRoute = { pattern: string; methods: string[]; name?: string; policies: string[] }

/** Rotas registradas, com as políticas de acesso que cada uma declara. */
function declaredRoutes(): DeclaredRoute[] {
  return Object.values(router.toJSON())
    .flat()
    .map(({ pattern, methods, name, middleware }) => ({
      pattern,
      methods,
      name,
      policies: [...middleware.all()].flatMap((entry) =>
        typeof entry === 'object' && 'name' in entry && entry.name === 'access'
          ? [String((entry as { args?: unknown }).args)]
          : []
      ),
    }))
}

const withPolicy = (policy: string) =>
  declaredRoutes().filter(({ policies }) => policies[0] === policy)

const urlOf = (name: string, params: Record<string, string> = {}) =>
  router.builder().params(params).make(name)!

async function signIn(client: ApiClient, user: User, password: string) {
  const response = await client
    .post(urlOf('v1.auth.access_tokens.store'))
    .json({ login: user.email, password })
  return (response.body() as { data: IssuedSession }).data
}

async function createPost(missionaryId: string) {
  return Post.create({ missionaryId, content: 'Notícias', slug: `post-${randomUUID()}` })
}

test.group('Políticas de acesso - declaração (ADR-0049)', () => {
  test('toda rota declara exatamente uma política', ({ assert }) => {
    const routes = declaredRoutes()

    assert.isAbove(routes.length, 50)
    for (const { pattern, methods, policies } of routes) {
      assert.lengthOf(policies, 1, `${methods.join()} ${pattern} deve declarar uma política`)
      assert.include(POLICIES, policies[0], pattern)
    }
  })

  test('uma rota privada que grava é strictWrite; a que só lê é strictRead', ({ assert }) => {
    for (const { pattern, methods, policies } of declaredRoutes()) {
      const writes = methods.some((method) => !READS.has(method))
      if (policies[0] === 'strictRead') assert.isFalse(writes, pattern)
      if (policies[0] === 'public') assert.isFalse(writes, pattern)
      if (policies[0] === 'strictWrite') assert.isTrue(writes, pattern)
    }
  })

  test('só o feed confia no token sem consultar o banco', ({ assert }) => {
    assert.deepEqual(
      withPolicy('jwtLocal').map(({ name }) => name),
      ['v1.feeds.index']
    )
  })

  test('toda gravação de um serviço passa por authorizedTransaction', async ({ assert }) => {
    // Transações sem alguém logado por trás, ou que confirmam a sessão de outro modo
    const ownRules = new Set([
      'auth/current_password_service.ts',
      'auth/login_attempt_service.ts',
      'auth/logout_service.ts',
      'auth/password_reset_service.ts',
      'auth/session/authorized_transaction.ts',
      'auth/session/refresh_incident_service.ts',
      'media_asset/media_processing_service.ts',
      'shared/counter/counter_buffer_service.ts',
      'shared/crypto/reencrypt_sensitive_data_service.ts',
      'user/create_admin_service.ts',
      'user/missionary_signup_service.ts',
      'user/supporter_signup_service.ts',
    ])
    const root = new URL('../../../../app/services/', import.meta.url)
    const files = await readdir(root, { recursive: true })

    for (const file of files.filter((name) => name.endsWith('.ts') && !ownRules.has(name))) {
      const source = await readFile(new URL(file, root), 'utf8')
      assert.notMatch(source, /\bdb\s*\.transaction\(/, file)
    }
  })
})

test.group('Políticas de acesso - comportamento (ADR-0049)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('nenhuma rota privada responde sem sessão, nem com um token alterado', async ({
    client,
    assert,
  }) => {
    const id = randomUUID()
    const { user, password } = await createTestUser()
    const { accessToken } = await signIn(client, user, password)
    const altered = `${accessToken.slice(0, -4)}AAAA`

    for (const policy of ['strictRead', 'strictWrite', 'jwtLocal']) {
      for (const { pattern, methods } of withPolicy(policy)) {
        const url = pattern.replace(/:\w+/g, id)
        const method = methods.find((name) => name !== 'HEAD')!.toLowerCase() as 'get'
        const anonymous = await client[method](url)
        const forged = await client[method](url).bearerToken(altered)
        assert.equal(anonymous.status(), 401, `${method} ${pattern}`)
        assert.equal(forged.status(), 401, `${method} ${pattern}`)
        assert.equal((forged.body() as { code: string }).code, 'E_INVALID_TOKEN')
      }
    }
  })

  test('depois de revogada, a sessão é recusada em toda rota estrita', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const { accessToken, session } = await signIn(client, user, password)
    const { sessions } = await sessionEngine()
    await db.transaction((trx) =>
      sessions.end(user.id, { reason: SessionRevocationReason.LOGOUT, familyId: session.fid }, trx)
    )

    for (const policy of ['strictRead', 'strictWrite']) {
      for (const { pattern, methods } of withPolicy(policy)) {
        // Cada rota conta no limite da pessoa, que não é o que se testa aqui
        await clearRateLimits()
        const method = methods.find((name) => name !== 'HEAD')!.toLowerCase() as 'get'
        const response = await client[method](pattern.replace(/:\w+/g, randomUUID())).bearerToken(
          accessToken
        )
        assert.equal(response.status(), 401, `${method} ${pattern}`)
        assert.equal((response.body() as { code: string }).code, 'E_SESSION_ENDED', pattern)
      }
    }
  }).timeout(15_000)

  test('o token não serve em outro navegador', async ({ client }) => {
    const { user, password } = await createTestUser()
    const { accessToken } = await signIn(client, user, password)

    const response = await client
      .get(urlOf('v1.feeds.index'))
      .header(BROWSER_BINDING_HEADER, newBrowserBinding())
      .bearerToken(accessToken)

    response.assertStatus(401)
    response.assertBodyContains({ code: 'E_INVALID_TOKEN' })
  })

  test('uma tela aberta por outra conta recebe 409 e não grava nada', async ({
    client,
    assert,
  }) => {
    const [ana, bruno] = [await createTestUser(), await createTestUser()]
    const anaSession = await signIn(client, ana.user, ana.password)
    const brunoSession = await signIn(client, bruno.user, bruno.password)

    const response = await client
      .patch(urlOf('v1.profile.update'))
      .bearerToken(brunoSession.accessToken)
      .header(SESSION_CONTEXT_HEADER, anaSession.session.contextId)
      .json({ fullName: 'Nome da Ana' })

    response.assertStatus(409)
    response.assertBodyContains({ code: 'E_CONTEXT_CHANGED' })
    await bruno.user.refresh()
    assert.equal(bruno.user.fullName, 'Test User')
  })

  test('o feed do apoiador não consulta a sessão; o do missionário, sim', async ({
    client,
    assert,
    cleanup,
  }) => {
    const supporter = await createTestUser()
    const missionary = await createActiveMissionary()
    const reader = await signIn(client, supporter.user, supporter.password)
    const author = await signIn(client, missionary.user, missionary.password)
    const original = SessionAuthority.prototype.confirm
    let confirmed = 0
    SessionAuthority.prototype.confirm = function (...args) {
      confirmed++
      return original.apply(this, args)
    }
    cleanup(() => {
      SessionAuthority.prototype.confirm = original
    })

    const read = await client.get(urlOf('v1.feeds.index')).bearerToken(reader.accessToken)
    read.assertStatus(200)
    assert.equal(confirmed, 0)

    const own = await client.get(urlOf('v1.feeds.index')).bearerToken(author.accessToken)
    own.assertStatus(200)
    assert.equal(confirmed, 1)
  })

  test('o guard estrito não usa nada do escritor nem do Dragonfly', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const { accessToken } = await signIn(client, user, password)
    const engine = await sessionEngine()
    const used: string[] = []
    const names = ['create', 'rotate', 'remove', 'releaseHold', 'holds', 'ping'] as const
    for (const name of names) {
      const original = engine.writer[name]
      Object.assign(engine.writer, {
        [name]: () => {
          used.push(name)
          throw new Error('o guard consultou o escritor')
        },
      })
      cleanup(() => void Object.assign(engine.writer, { [name]: original }))
    }

    const read = await client.get(urlOf('v1.profile.show')).bearerToken(accessToken)
    const write = await client
      .patch(urlOf('v1.profile.update'))
      .bearerToken(accessToken)
      .json({ fullName: 'Nome novo' })

    read.assertStatus(200)
    write.assertStatus(200)
    assert.isEmpty(used)
  })

  test('sem resposta do banco a rota responde 503, nunca 401', async ({ client, cleanup }) => {
    const { user, password } = await createTestUser()
    const { accessToken } = await signIn(client, user, password)
    const query = User.query
    User.query = () => {
      throw new Error('banco fora do ar')
    }
    cleanup(() => {
      User.query = query
    })

    const response = await client.get(urlOf('v1.profile.show')).bearerToken(accessToken)

    response.assertStatus(503)
    response.assertBodyContains({ code: 'E_AUTHORITY_UNAVAILABLE' })
  })

  test('uma sessão encerrada entre a conferência e a gravação não grava nada', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const author = await createActiveMissionary()
    const missionary = await Missionary.findByOrFail('userId', author.user.id)
    const post = await createPost(missionary.id)
    const { accessToken } = await signIn(client, user, password)
    const { sessions } = await sessionEngine()
    const original = SessionAuthority.prototype.confirm
    SessionAuthority.prototype.confirm = async function (...args) {
      const confirmed = await original.apply(this, args)
      await db.transaction((trx) =>
        sessions.end(user.id, { reason: SessionRevocationReason.LOGOUT_ALL }, trx)
      )
      return confirmed
    }
    cleanup(() => {
      SessionAuthority.prototype.confirm = original
    })

    const response = await client
      .post(urlOf('v1.post_likes.store', { id: post.id }))
      .bearerToken(accessToken)

    response.assertStatus(401)
    response.assertBodyContains({ code: 'E_SESSION_ENDED' })
    assert.isEmpty(await Like.query().where('userId', user.id))
  })

  test('as leituras públicas ignoram o token; as de quem está logado o usam', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const missionary = await Missionary.findByOrFail('userId', user.id)
    const post = await createPost(missionary.id)
    const { accessToken } = await signIn(client, user, password)
    const like = await client
      .post(urlOf('v1.post_likes.store', { id: post.id }))
      .bearerToken(accessToken)
    like.assertStatus(200)
    const isLiked = (response: { body(): unknown }) =>
      (response.body() as { data: { post: { isLiked: boolean } } }).data.post.isLiked

    const shared = await client
      .get(urlOf('v1.posts.show', { id: post.id }))
      .bearerToken('um token qualquer')
    const own = await client.get(`/api/v1/viewer/posts/${post.id}`).bearerToken(accessToken)

    shared.assertStatus(200)
    own.assertStatus(200)
    assert.isFalse(isLiked(shared))
    assert.isTrue(isLiked(own))
    assert.match(String(shared.header('cache-control')), /^public/)
    assert.equal(own.header('cache-control'), 'private, no-store')
  })

  test('um missionário ainda não aprovado não usa um token antigo', async ({ client }) => {
    const { user, password } = await createActiveMissionary()
    const { accessToken } = await signIn(client, user, password)
    await Missionary.query()
      .where('userId', user.id)
      .update({ status: MissionaryStatus.PENDING_APPROVAL })

    const response = await client.get(urlOf('v1.feeds.index')).bearerToken(accessToken)

    response.assertStatus(401)
  })
})
