import { SESSION_ABSOLUTE_SECONDS, SESSION_IDLE_SECONDS } from '#constants/auth_session'
import { refreshWriterConnection } from '#config/redis'
import { UserRole } from '#enums/user/user_role'
import { RefreshWriter } from '#services/auth/session/refresh_writer'
import { FaultProxy } from '#tests/helpers/fault_proxy'
import {
  WriterSandbox,
  idleLimit,
  newSession,
  nowInSeconds,
  rotationOf,
} from '#tests/helpers/refresh_writer_helper'
import { newRefreshSecret, refreshDigest } from '#utils/session_secret'
import type { NewWriterSession, RotationOutcome } from '#types/services/auth/session'
import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'
import type { Redis } from 'ioredis'
import { randomUUID } from 'node:crypto'

/** Só o tipo da resposta a uma renovação. */
const kindOf = async (rotation: Promise<RotationOutcome>) => {
  const { kind } = await rotation
  return kind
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
        rotationOf(session, { nextSecretDigest: refreshDigest(next)! })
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

  test('entre dez usos simultâneos do mesmo segredo, só um renova', async ({ assert }) => {
    for (let round = 0; round < 20; round++) {
      const session = await sandbox.signIn()
      const replicas = Array.from({ length: 10 }, () => sandbox.replica())
      await settleAll(replicas.map((replica) => replica.ping()))

      const outcomes = await settleAll(
        replicas.map((replica) => replica.rotate(rotationOf(session)))
      )

      const kinds = outcomes.map((outcome) => outcome.kind).sort()
      assert.deepEqual(kinds, [...Array(8).fill('held'), 'incident', 'rotated'])
    }
  }).timeout(20_000)

  test('o prazo sem uso vale até 1 s antes de 7 dias e acaba exatamente nele, para {$self}')
    .with(ROLES)
    .run(async ({ assert }, role) => {
      const now = nowInSeconds()
      const loginAt = now - 30 * 86_400

      const alive = await sandbox.signIn({ role })
      // NOTE: 2 s de folga: o relógio pode virar o segundo entre a preparação e a troca
      await sandbox.backdate(alive, { loginAt, lastUsedAt: now - SESSION_IDLE_SECONDS + 2 })
      assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(alive))), 'rotated')

      const over = await sandbox.signIn({ role })
      await sandbox.backdate(over, { loginAt, lastUsedAt: now - SESSION_IDLE_SECONDS })
      assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(over))), 'ended')
    })

  test('o teto de 90 dias vale mesmo com uso recente, para {$self}')
    .with(ROLES)
    .run(async ({ assert }, role) => {
      const now = nowInSeconds()

      const alive = await sandbox.signIn({ role })
      const loginAt = now - SESSION_ABSOLUTE_SECONDS + 2
      await sandbox.backdate(alive, { loginAt, lastUsedAt: now - 60 })
      const outcome = await sandbox.writer.rotate(rotationOf(alive))
      if (outcome.kind !== 'rotated') throw new Error('deveria renovar antes do teto')
      assert.equal(outcome.idleExpiresAt, loginAt + SESSION_ABSOLUTE_SECONDS)

      const over = await sandbox.signIn({ role })
      const endedLogin = now - SESSION_ABSOLUTE_SECONDS
      await sandbox.backdate(over, { loginAt: endedLogin, lastUsedAt: now - 60 })
      assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(over))), 'ended')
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
    await sandbox.writer.rotate(rotationOf(phone))

    const reuse = await sandbox.writer.rotate(rotationOf(phone))

    assert.containsSubset(reuse, { kind: 'incident', reason: 'REUSED' })
    assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(computer))), 'held')
    assert.containsSubset(await sandbox.writer.create(newSession({ userId: phone.userId })), {
      kind: 'held',
    })
    assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(stranger))), 'rotated')
  })

  test('um pacote de duas gerações atrás e um segredo incoerente também bloqueiam', async ({
    assert,
  }) => {
    const old = await sandbox.signIn()
    const second = newRefreshSecret()
    await sandbox.writer.rotate(rotationOf(old, { nextSecretDigest: refreshDigest(second)! }))
    await sandbox.writer.rotate(rotationOf({ ...old, secret: second, generation: 1 }))
    assert.containsSubset(await sandbox.writer.rotate(rotationOf(old)), { reason: 'STALE_CONTEXT' })

    const odd = await sandbox.signIn()
    const outcome = await sandbox.writer.rotate(rotationOf({ ...odd, secret: newRefreshSecret() }))
    assert.containsSubset(outcome, { kind: 'incident', reason: 'CONFLICT' })
  })

  test('sem o vínculo do navegador, nada é bloqueado', async ({ assert }) => {
    const session = await sandbox.signIn()
    const other = newSession()

    for (const wrong of [{ binding: other.binding }, { contextId: other.contextId }]) {
      assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(session, wrong))), 'ended')
    }
    const guessed = rotationOf(session, { familyId: randomUUID() })
    assert.equal(await kindOf(sandbox.writer.rotate(guessed)), 'ended')

    assert.isEmpty(await sandbox.writer.holds())
    assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(session))), 'rotated')
  })

  test('o bloqueio só sai para o incidente que o criou', async ({ assert }) => {
    const session = await sandbox.signIn()
    await sandbox.writer.rotate(rotationOf(session))
    await sandbox.writer.rotate(rotationOf(session))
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
      assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(session))), 'ended')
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
    assert.equal(await kindOf(sandbox.writer.rotate(rotationOf(session))), 'rotated')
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
    const lost = await replica.rotate(rotationOf(session)).catch((error) => error)
    assert.equal(lost.code, 'E_REFRESH_UNCERTAIN')

    await proxy.refuse()
    // NOTE: esta falha garante que a queda já foi percebida; antes disso, um envio seria incerto
    const removal = await replica.remove(session.userId, [session.familyId]).catch((error) => error)
    assert.equal(removal.code, 'E_AUTH_UNAVAILABLE')
    const refused = await replica.rotate(rotationOf(session)).catch((error) => error)
    assert.equal(refused.code, 'E_AUTH_UNAVAILABLE')
  })

  test('um registro adulterado é recusado antes de qualquer troca', async ({ assert }) => {
    const session = await sandbox.signIn()
    const key = sandbox.sessionKey(session)
    const tampered = String(await sandbox.raw.get(key)).replace(/:U$/, ':X')
    await sandbox.raw.set(key, tampered)

    const error = await sandbox.writer.rotate(rotationOf(session)).catch((reason) => reason)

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
          rotateSession: async () => ['ROTATED', owner, role, '30', '1', idle, '10', '5'],
        } as unknown as Redis,
        sandbox.namespace
      )

      const error = await writer.rotate(rotationOf(session)).catch((reason) => reason)
      assert.equal(error.code, 'E_REFRESH_UNCERTAIN')
    })
})
