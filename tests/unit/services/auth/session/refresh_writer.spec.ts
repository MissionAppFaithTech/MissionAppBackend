import {
  ACCESS_TTL_SECONDS,
  REFRESH_RECOVERY_MS,
  RENEWAL_WINDOW_SECONDS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '#constants/auth_session'
import { refreshWriterConnection } from '#config/redis'
import { UserRole } from '#enums/user/user_role'
import { RefreshWriter } from '#services/auth/session/refresh_writer'
import { FaultProxy } from '#tests/helpers/fault_proxy'
import {
  WriterSandbox,
  idleLimit,
  newCandidate,
  newSession,
  nowInSeconds,
  presentedBy,
  renewalOf,
} from '#tests/helpers/refresh_writer_helper'
import { newRefreshSecret, refreshDigest } from '#utils/session_secret'
import type { NewWriterSession, RenewalOutcome } from '#types/services/auth/session'
import { settleAll } from '#utils/settle_all'
import type { Assert } from '@japa/assert'
import { test } from '@japa/runner'
import { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

/** Só o tipo da resposta a uma renovação. */
const kindOf = async (rotation: Promise<RenewalOutcome>) => {
  const { kind } = await rotation
  return kind
}

/**
 * A cópia some até o limite, nunca depois. O Dragonfly às vezes marca alguns milissegundos
 * antes do prazo pedido; quem decide a reentrega é o limite exato, gravado na sessão.
 */
const assertGoneBy = (assert: Assert, expiresAt: number, limit: number) => {
  assert.isAtMost(expiresAt, limit)
  assert.isAbove(expiresAt, limit - 100)
}

const ROLES = [UserRole.SUPPORTER, UserRole.MISSIONARY, UserRole.ADMIN]

test.group('RefreshWriter - renovação', (group) => {
  let sandbox: WriterSandbox
  group.each.setup(() => {
    sandbox = new WriterSandbox()
    return () => sandbox.close()
  })

  test('mil renovações conservam o início e o teto de 90 dias', async ({ assert }) => {
    const session = await sandbox.signIn({ role: UserRole.MISSIONARY })

    for (let generation = 1; generation <= 1000; generation++) {
      const next = newRefreshSecret()
      const outcome = await sandbox.writer.rotate(
        presentedBy(session),
        newCandidate({ secretDigest: refreshDigest(next)! })
      )
      if (outcome.kind !== 'rotated') throw new Error(`parou na geração ${generation}`)
      session.secret = next
      session.generation = outcome.generation

      if (generation === 1000) {
        assert.equal(outcome.generation, 1000)
        assert.equal(outcome.role, UserRole.MISSIONARY)
        assert.equal(outcome.loginAt, session.loginAt)
        assert.equal(outcome.absoluteExpiresAt, session.loginAt + SESSION_ABSOLUTE_SECONDS)
        assert.equal(outcome.idleExpiresAt, idleLimit(outcome.rotatedAt))
      }
    }
  }).timeout(20_000)

  test('dez usos simultâneos do mesmo segredo dão uma troca só, a mesma para todos', async ({
    assert,
  }) => {
    for (let round = 0; round < 20; round++) {
      const session = await sandbox.signIn()
      const replicas = Array.from({ length: 10 }, () => sandbox.replica())
      await settleAll(replicas.map((replica) => replica.ping()))
      const candidates = replicas.map(() => newCandidate())

      const outcomes = await settleAll(
        replicas.map((replica, index) => replica.rotate(presentedBy(session), candidates[index]))
      )

      const winner = outcomes.findIndex((outcome) => outcome.kind === 'rotated')
      const others = outcomes.filter((_, index) => index !== winner)
      for (const other of others) {
        assert.deepEqual(other, {
          ...outcomes[winner],
          ...candidates[winner],
          kind: 'recovered',
        } as RenewalOutcome)
      }
      assert.lengthOf(others, 9)
    }
  }).timeout(20_000)

  test('só renova nos últimos 45 s do access, ou depois dele', async ({ assert }) => {
    const strict = sandbox.replica({}, RENEWAL_WINDOW_SECONDS)
    const due = ACCESS_TTL_SECONDS - RENEWAL_WINDOW_SECONDS
    const session = await sandbox.signIn()

    // NOTE: 2 s de folga: o relógio pode virar o segundo entre a preparação e a troca
    await sandbox.backdate(session, {
      loginAt: nowInSeconds() - due + 2,
      lastUsedAt: nowInSeconds() - due + 2,
    })
    assert.equal(await strict.check(presentedBy(session)), 'current')
    assert.equal(await kindOf(strict.rotate(...renewalOf(session))), 'early')
    assert.equal(await kindOf(strict.resume(...renewalOf(session))), 'early')

    await sandbox.elapse(session, 2000)
    assert.equal(await kindOf(strict.rotate(...renewalOf(session))), 'rotated')
  })

  test('o prazo sem uso vale até 1 s antes de 7 dias e acaba exatamente nele, para {$self}')
    .with(ROLES)
    .run(async ({ assert }, role) => {
      const now = nowInSeconds()
      const loginAt = now - 30 * 86_400

      const alive = await sandbox.signIn({ role })
      // NOTE: 2 s de folga: o relógio pode virar o segundo entre a preparação e a troca
      await sandbox.backdate(alive, { loginAt, lastUsedAt: now - SESSION_IDLE_SECONDS + 2 })
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(alive))), 'rotated')

      const over = await sandbox.signIn({ role })
      await sandbox.backdate(over, { loginAt, lastUsedAt: now - SESSION_IDLE_SECONDS })
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(over))), 'ended')
    })

  test('o teto de 90 dias vale mesmo com uso recente, para {$self}')
    .with(ROLES)
    .run(async ({ assert }, role) => {
      const now = nowInSeconds()

      const alive = await sandbox.signIn({ role })
      const loginAt = now - SESSION_ABSOLUTE_SECONDS + 2
      await sandbox.backdate(alive, { loginAt, lastUsedAt: now - 60 })
      const outcome = await sandbox.writer.rotate(...renewalOf(alive))
      if (outcome.kind !== 'rotated') throw new Error('deveria renovar antes do teto')
      assert.equal(outcome.idleExpiresAt, loginAt + SESSION_ABSOLUTE_SECONDS)

      const over = await sandbox.signIn({ role })
      const endedLogin = now - SESSION_ABSOLUTE_SECONDS
      await sandbox.backdate(over, { loginAt: endedLogin, lastUsedAt: now - 60 })
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(over))), 'ended')
    })
})

test.group('RefreshWriter - resposta perdida', (group) => {
  let sandbox: WriterSandbox
  group.each.setup(() => {
    sandbox = new WriterSandbox()
    return () => sandbox.close()
  })

  test('{$self} de novo entrega a mesma troca, sem estender nada')
    .with(['rotate', 'resume'] as const)
    .run(async ({ assert }, operation) => {
      const session = await sandbox.signIn({ role: UserRole.MISSIONARY })
      const winner = newCandidate()
      const first = await sandbox.writer.rotate(presentedBy(session), winner)
      const stored = await sandbox.raw.get(sandbox.sessionKey(session))

      assert.equal(await sandbox.writer.check(presentedBy(session)), 'recoverable')
      const again = await sandbox.writer[operation](...renewalOf(session))

      assert.deepEqual(again, { ...first, ...winner, kind: 'recovered' } as RenewalOutcome)
      assert.equal(await sandbox.raw.get(sandbox.sessionKey(session)), stored)
      assert.isEmpty(await sandbox.writer.holds())
    })

  test('a reentrega dura 30 s em ponto', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(session))
    const state = (await sandbox.raw.get(sandbox.sessionKey(session)))!.split(':')
    const changedAt = Number(state[3])
    const copy = sandbox.capsuleKey(session, 0)
    assert.equal(Number(state.at(-1)), changedAt + 30_000)
    assertGoneBy(assert, await sandbox.raw.pexpiretime(copy), changedAt + 30_000)

    // NOTE: a cópia continua guardada, para provar que quem decide é o prazo da sessão
    await sandbox.raw.persist(copy)
    await sandbox.elapse(session, 30_000 - 500 - (Date.now() - changedAt))
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'recovered')

    await sandbox.elapse(session, 500)
    assert.equal(await sandbox.writer.check(presentedBy(session)), 'old')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'unrecoverable')
    assert.isEmpty(await sandbox.writer.holds())
  })

  test('perto do fim da sessão, a reentrega não passa do prazo que o segredo já tinha', async ({
    assert,
  }) => {
    const session = await sandbox.signIn()
    const lastUsedAt = nowInSeconds() - SESSION_IDLE_SECONDS + 8
    await sandbox.backdate(session, { loginAt: lastUsedAt - 60, lastUsedAt })

    await sandbox.writer.rotate(...renewalOf(session))

    const state = (await sandbox.raw.get(sandbox.sessionKey(session)))!.split(':')
    const limit = idleLimit(lastUsedAt) * 1000
    assert.equal(Number(state.at(-1)), limit)
    assertGoneBy(assert, await sandbox.raw.pexpiretime(sandbox.capsuleKey(session, 1)), limit)
  })

  test('retomar um pedido que nunca chegou faz a troca, uma vez', async ({ assert }) => {
    const session = await sandbox.signIn()
    assert.equal(await sandbox.writer.check(presentedBy(session)), 'current')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'rotated')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'recovered')
  })

  test('uma cópia que sobrou sem a troca não vale, e a próxima troca a substitui', async ({
    assert,
  }) => {
    const session = await sandbox.signIn()
    await sandbox.raw.set(sandbox.capsuleKey(session, 0), 'sobra')
    assert.equal(await sandbox.writer.check(presentedBy(session)), 'current')

    const winner = newCandidate()
    await sandbox.writer.rotate(presentedBy(session), winner)
    const again = await sandbox.writer.resume(...renewalOf(session))
    assert.containsSubset(again, { kind: 'recovered', capsule: winner.capsule })
  })

  test('sem a cópia, só esta sessão se perde', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(session))
    await sandbox.raw.del(sandbox.capsuleKey(session, 0))

    assert.equal(await sandbox.writer.check(presentedBy(session)), 'old')
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(session))), 'unrecoverable')
    assert.isEmpty(await sandbox.writer.holds())
  })

  test('uma sessão encerrada não entrega a troca que ficou guardada', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(session))
    await sandbox.writer.remove(session.userId, [session.familyId])

    assert.equal(await sandbox.raw.exists(sandbox.capsuleKey(session, 0)), 1)
    assert.equal(await sandbox.writer.check(presentedBy(session)), 'ended')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'ended')
  })

  test('uma troca com dado fora do formato não muda nada: {name}')
    .with([
      { name: 'segredo', change: { secretDigest: 'x' } },
      { name: 'cópia vazia', change: { capsule: '' } },
      { name: 'cópia com separador', change: { capsule: 'a:b' } },
      { name: 'cópia enorme', change: { capsule: 'a'.repeat(4097) } },
      { name: 'id do access', change: { accessTokenId: 'x' } },
      { name: 'chave do access', change: { accessKeyId: 'a:b' } },
    ])
    .run(async ({ assert }, { change }) => {
      const session = await sandbox.signIn()
      const stored = await sandbox.raw.get(sandbox.sessionKey(session))

      const outcome = sandbox.writer.rotate(presentedBy(session), newCandidate(change))

      assert.equal(await kindOf(outcome), 'ended')
      assert.equal(await sandbox.raw.get(sandbox.sessionKey(session)), stored)
      assert.equal(await sandbox.raw.exists(sandbox.capsuleKey(session, 0)), 0)
    })
})

test.group('RefreshWriter - segredo já usado', (group) => {
  let sandbox: WriterSandbox
  group.each.setup(() => {
    sandbox = new WriterSandbox()
    return () => sandbox.close()
  })

  test('o segundo uso bloqueia todas as sessões da conta, e só dela', async ({ assert }) => {
    const phone = await sandbox.signIn()
    const computer = await sandbox.signIn({ userId: phone.userId })
    const stranger = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(phone))
    await sandbox.elapse(phone, REFRESH_RECOVERY_MS)

    const reuse = await sandbox.writer.rotate(...renewalOf(phone))

    assert.containsSubset(reuse, { kind: 'incident', reason: 'REUSED' })
    assert.equal(await sandbox.writer.check(presentedBy(computer)), 'held')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(computer))), 'held')
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(computer))), 'held')
    assert.containsSubset(await sandbox.writer.create(newSession({ userId: phone.userId })), {
      kind: 'held',
    })
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(stranger))), 'rotated')
  })

  test('um pacote de duas gerações atrás bloqueia mesmo dentro dos 30 s', async ({ assert }) => {
    const session = await sandbox.signIn()
    const second = newRefreshSecret()
    await sandbox.writer.rotate(
      presentedBy(session),
      newCandidate({ secretDigest: refreshDigest(second)! })
    )
    await sandbox.writer.rotate(...renewalOf({ ...session, secret: second, generation: 1 }))

    assert.equal(await sandbox.writer.check(presentedBy(session)), 'old')
    assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session))), 'unrecoverable')
    assert.isEmpty(await sandbox.writer.holds())

    const outcome = await sandbox.writer.rotate(...renewalOf(session))
    assert.containsSubset(outcome, { kind: 'incident', reason: 'STALE_CONTEXT' })
  })

  test('um segredo que nunca existiu não renova nem bloqueia a conta', async ({ assert }) => {
    const session = await sandbox.signIn()
    const invented = { ...session, secret: newRefreshSecret() }
    for (const generation of [0, 1, 5]) {
      const odd = { ...invented, generation }
      assert.equal(await sandbox.writer.check(presentedBy(odd)), 'ended')
      assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(odd))), 'ended')
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(odd))), 'ended')
    }

    await sandbox.writer.rotate(...renewalOf(session))
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(invented))), 'ended')
    assert.isEmpty(await sandbox.writer.holds())
  })

  test('conferir um segredo antigo nunca bloqueia a conta', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(session))
    await sandbox.elapse(session, REFRESH_RECOVERY_MS)

    assert.equal(await sandbox.writer.check(presentedBy(session)), 'old')

    assert.isEmpty(await sandbox.writer.holds())
  })

  test('sem o vínculo do navegador, nada é bloqueado', async ({ assert }) => {
    const session = await sandbox.signIn()
    const other = newSession()

    for (const wrong of [
      { binding: other.binding },
      { browserKey: other.browserKey },
      { contextId: other.contextId },
    ]) {
      assert.equal(await sandbox.writer.check(presentedBy(session, wrong)), 'ended')
      assert.equal(await kindOf(sandbox.writer.resume(...renewalOf(session, wrong))), 'ended')
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(session, wrong))), 'ended')
    }
    const guessed = renewalOf(session, { familyId: randomUUID() })
    assert.equal(await kindOf(sandbox.writer.rotate(...guessed)), 'ended')

    assert.isEmpty(await sandbox.writer.holds())
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(session))), 'rotated')
  })

  test('o bloqueio só sai para o incidente que o criou', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(...renewalOf(session))
    await sandbox.elapse(session, REFRESH_RECOVERY_MS)
    await sandbox.writer.rotate(...renewalOf(session))
    const [hold] = await sandbox.writer.holds()

    assert.equal(hold.userId, session.userId)
    assert.isFalse(await sandbox.writer.releaseHold({ ...hold, incidentId: randomUUID() }))
    assert.lengthOf(await sandbox.writer.holds(), 1)

    assert.isTrue(await sandbox.writer.releaseHold(hold))
    assert.isTrue(await sandbox.writer.releaseHold(hold), 'repetir não é erro')
    assert.containsSubset(await sandbox.writer.create(newSession({ userId: hold.userId })), {
      kind: 'created',
    })
  })
})

test.group('RefreshWriter - encerramento e quedas', (group) => {
  let sandbox: WriterSandbox
  group.each.setup(() => {
    sandbox = new WriterSandbox()
    return () => sandbox.close()
  })

  test('uma sessão removida nunca volta a renovar', async ({ assert }) => {
    const sessions = [await sandbox.signIn()]
    const { userId } = sessions[0]
    for (let index = 0; index < 70; index++) sessions.push(await sandbox.signIn({ userId }))

    await sandbox.writer.remove(
      userId,
      sessions.map((session) => session.familyId)
    )

    for (const session of [sessions[0], sessions[70]]) {
      assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(session))), 'ended')
      assert.equal(await sandbox.raw.exists(sandbox.sessionKey(session)), 0)
    }
    await sandbox.writer.remove(userId, [])
  })

  test('uma sessão com dado faltando não é criada: {name}')
    .with([
      { name: 'papel', change: { role: undefined } },
      { name: 'segredo', change: { secretDigest: '' } },
      { name: 'contexto', change: { contextId: 'x' } },
      { name: 'início', change: { loginAt: Number.NaN } },
      { name: 'vínculo', change: { binding: Buffer.alloc(4) } },
      { name: 'chave do navegador', change: { browserKey: Buffer.alloc(4) } },
    ])
    .run(async ({ assert }, { change }) => {
      const session = { ...newSession(), ...change } as NewWriterSession

      const error = await sandbox.writer.create(session).catch((reason) => reason)
      assert.equal(error.code, 'E_AUTH_UNAVAILABLE')
      assert.equal(await sandbox.raw.exists(sandbox.sessionKey(session)), 0)
    })

  test('o mesmo identificador nunca cria duas sessões', async ({ assert }) => {
    const session = await sandbox.signIn()
    await assert.rejects(() => sandbox.writer.create(session), /indisponível/)
    assert.equal(await kindOf(sandbox.writer.rotate(...renewalOf(session))), 'rotated')
  })

  test('com o escritor parado, recusa sem enviar; com a resposta perdida, diz que é incerto', async ({
    assert,
    cleanup,
  }) => {
    const { host, port } = refreshWriterConnection
    const proxy = await FaultProxy.start({ host: host!, port: port! })
    cleanup(() => proxy.refuse())
    const replica = sandbox.replica({ host: '127.0.0.1', port: proxy.port, commandTimeout: 200 })
    const session = await sandbox.signIn()
    await replica.ping()

    await proxy.freeze()
    const lost = await replica.rotate(...renewalOf(session)).catch((error) => error)
    assert.equal(lost.code, 'E_REFRESH_UNCERTAIN')

    await proxy.refuse()
    // NOTE: esta falha garante que a queda já foi percebida; antes disso, um envio seria incerto
    const removal = await replica.remove(session.userId, [session.familyId]).catch((error) => error)
    assert.equal(removal.code, 'E_AUTH_UNAVAILABLE')
    const refused = await replica.rotate(...renewalOf(session)).catch((error) => error)
    assert.equal(refused.code, 'E_AUTH_UNAVAILABLE')
  })

  test('numa piscada da conexão, os pedidos esperam ela voltar', async ({ assert, cleanup }) => {
    const client = new Redis({ ...refreshWriterConnection, lazyConnect: true })
    cleanup(() => client.disconnect())
    const replica = new RefreshWriter(client, sandbox.namespace)
    const session = await sandbox.signIn()
    await replica.ping()
    const listeners = client.listenerCount('ready')

    client.disconnect(true)
    await once(client, 'close')
    const states = await settleAll(
      Array.from({ length: 20 }, () => replica.check(presentedBy(session)))
    )

    assert.deepEqual(new Set(states), new Set(['current']))
    assert.equal(client.listenerCount('ready'), listeners)
  })

  test('um registro adulterado é recusado antes de qualquer troca', async ({ assert }) => {
    const session = await sandbox.signIn()
    const key = sandbox.sessionKey(session)
    const tampered = String(await sandbox.raw.get(key)).replace(':U:', ':X:')
    await sandbox.raw.set(key, tampered)

    const error = await sandbox.writer.rotate(...renewalOf(session)).catch((reason) => reason)

    assert.equal(error.code, 'E_AUTH_UNAVAILABLE')
    assert.equal(await sandbox.raw.get(key), tampered)
  })

  test('uma troca confirmada com dados estranhos é incerta: {$self}')
    .with(['outro titular', 'papel desconhecido', 'número inválido'])
    .run(async ({ assert }, problem) => {
      const session = newSession()
      const owner = problem === 'outro titular' ? randomUUID() : session.userId
      const role = problem === 'papel desconhecido' ? 'X' : 'U'
      const idle = problem === 'número inválido' ? 'x' : '20'
      const writer = new RefreshWriter(
        {
          status: 'ready',
          on() {},
          defineCommand() {},
          renewSession: async () => ['ROTATED', owner, role, '30', '1', idle, '10', '5'],
        } as unknown as Redis,
        sandbox.namespace
      )

      const error = await writer.rotate(...renewalOf(session)).catch((reason) => reason)
      assert.equal(error.code, 'E_REFRESH_UNCERTAIN')
    })
})
