import {
  ACCESS_TTL_SECONDS,
  REFRESH_RECOVERY_MS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import AuthRevocationEvent from '#models/auth_revocation_event'
import AuthSession from '#models/auth_session'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { refreshWriterConnection } from '#config/redis'
import { createTestUser } from '#tests/functional/auth/helpers'
import { FaultProxy } from '#tests/helpers/fault_proxy'
import { WriterSandbox, ageRecord } from '#tests/helpers/refresh_writer_helper'
import {
  newBrowser,
  refreshInputOf,
  sessionEngine,
  signInWith,
  testRecoveryKeys,
} from '#tests/helpers/session_engine_helper'
import type { TestEngine } from '#tests/helpers/session_engine_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { settleAll } from '#utils/settle_all'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'

/** Código do erro, ou `ok` quando a operação passa. */
const codeOf = async (operation: Promise<unknown>): Promise<string> => {
  try {
    await operation
    return 'ok'
  } catch (error) {
    return (error as { code: string }).code
  }
}

// NOTE: sem transação global: as corridas precisam de conexões diferentes
test.group('Sessões (ADR-0049)', (group) => {
  let sandbox: WriterSandbox
  let engine: TestEngine
  const userIds: string[] = []

  group.each.setup(() => {
    sandbox = new WriterSandbox()
    engine = sessionEngine(sandbox)
    return async () => {
      await sandbox.close()
      await User.query().whereIn('id', userIds.splice(0)).delete()
    }
  })

  async function person(changes: Partial<User> = {}): Promise<User> {
    const { user } = await createTestUser()
    userIds.push(user.id)
    // NOTE: relê a conta: papel e outros padrões são preenchidos pelo banco
    await user.merge(changes).save()
    return user.refresh()
  }

  const principalOf = async ({ accessToken, session }: IssuedSession, binding: Buffer) => {
    const verified = await engine.tokens.verify(accessToken, {
      binding,
      contextId: session.contextId,
    })
    if (!verified.ok) throw new Error('o token de teste deveria valer')
    return verified.principal
  }

  const confirm = async (issued: IssuedSession, binding: Buffer) =>
    codeOf(engine.authority.confirm(await principalOf(issued, binding), binding))

  test('o login grava uma sessão com o mesmo início no banco, no escritor e na resposta', async ({
    assert,
  }) => {
    const user = await person()
    const { issued, binding, browser } = await signInWith(engine, user)
    const { session } = issued

    const row = await AuthSession.findOrFail(session.fid)
    assert.equal(row.startedAt.toUnixInteger(), session.loginAt)
    assert.equal(row.expiresAt.toUnixInteger(), session.absoluteExpiresAt)
    assert.equal(session.absoluteExpiresAt, session.loginAt + SESSION_ABSOLUTE_SECONDS)
    assert.equal(session.idleExpiresAt, session.loginAt + SESSION_IDLE_SECONDS)
    assert.equal(session.accessExpiresAt, session.loginAt + ACCESS_TTL_SECONDS)
    assert.isTrue(row.proofHash.equals(binding))
    assert.notInclude(JSON.stringify(row), issued.refreshToken)

    const renewed = await engine.sessions.refresh(refreshInputOf(issued, browser))
    assert.equal(renewed.session.generation, 1)
    assert.equal(renewed.session.loginAt, session.loginAt)
    assert.equal(renewed.session.contextId, session.contextId)
    assert.equal(await confirm(renewed, binding), 'ok')
  })

  test('um login desfeito não deixa sessão no banco nem no escritor', async ({ assert }) => {
    const user = await person()
    const browser = newBrowser()
    let issued!: IssuedSession

    await assert.rejects(() =>
      db.transaction(async (trx) => {
        issued = await engine.sessions.open(user, browser, trx)
        throw new Error('login desfeito')
      })
    )

    assert.isNull(await AuthSession.find(issued.session.fid))
    assert.equal(
      await codeOf(engine.sessions.refresh(refreshInputOf(issued, browser))),
      'E_SESSION_ENDED'
    )
  })

  /** Tudo o que aconteceu com a sessão, 30 s antes: a última troca já não é entregue. */
  const passRecovery = async ({ session }: IssuedSession) => {
    await ageRecord(
      sandbox.raw,
      sandbox.sessionKey({ userId: session.sub, familyId: session.fid }),
      REFRESH_RECOVERY_MS
    )
  }

  test('uma resposta perdida é entregue de novo: os mesmos tokens e prazos', async ({ assert }) => {
    const { issued, browser } = await signInWith(engine, await person())
    const input = refreshInputOf(issued, browser)
    const replica = engine.replica({ writer: sandbox.replica() })

    const lost = await engine.sessions.refresh(input)

    assert.deepEqual(await replica.sessions.check(input), { state: 'recoverable' })
    assert.deepEqual(await replica.sessions.resume(input), lost)
    assert.deepEqual(await engine.sessions.refresh(input), lost)
    const next = await engine.sessions.refresh(refreshInputOf(lost, browser))
    assert.equal(next.session.generation, 2, 'o segredo recuperado renova normalmente')
  })

  test('dois refreshes simultâneos dão o mesmo par, e nenhuma sessão acaba', async ({ assert }) => {
    const { issued, browser } = await signInWith(engine, await person())
    const input = refreshInputOf(issued, browser)
    const replica = engine.replica({ writer: sandbox.replica() })
    await replica.writer.ping()

    const [first, second] = await settleAll([
      engine.sessions.refresh(input),
      replica.sessions.refresh(input),
    ])

    assert.deepEqual(first, second)
    assert.equal(await confirm(first, browser.binding), 'ok')
  })

  test('retomar tarde demais encerra só aquela sessão, também no banco', async ({ assert }) => {
    const user = await person()
    const late = await signInWith(engine, user)
    const other = await signInWith(engine, user)
    const input = refreshInputOf(late.issued, late.browser)
    const lost = await engine.sessions.refresh(input)
    await passRecovery(late.issued)

    assert.deepEqual(await engine.sessions.check(input), { state: 'old' })
    assert.equal(await confirm(lost, late.binding), 'ok', 'conferir não encerra nada')
    assert.equal(await codeOf(engine.sessions.resume(input)), 'E_REFRESH_RECOVERY_EXPIRED')

    const row = await AuthSession.findOrFail(late.issued.session.fid)
    assert.equal(row.revocationReason, SessionRevocationReason.RECOVERY_EXPIRED)
    assert.equal(await confirm(lost, late.binding), 'E_SESSION_ENDED')
    assert.equal(
      await codeOf(engine.sessions.refresh(refreshInputOf(lost, late.browser))),
      'E_SESSION_ENDED'
    )
    assert.equal(await confirm(other.issued, other.binding), 'ok')
    assert.isNull(await AuthRevocationEvent.findBy('userId', user.id))
  })

  test('uma réplica com outra chave de recuperação não entrega nada nem acusa roubo', async ({
    assert,
  }) => {
    const { issued, browser } = await signInWith(engine, await person())
    const input = refreshInputOf(issued, browser)
    const lost = await engine.sessions.refresh(input)
    const misconfigured = engine.replica({ recoveryKeys: testRecoveryKeys() })

    assert.equal(await codeOf(misconfigured.sessions.resume(input)), 'E_AUTH_UNAVAILABLE')
    assert.equal(await codeOf(misconfigured.sessions.refresh(input)), 'E_AUTH_UNAVAILABLE')

    assert.deepEqual(await engine.sessions.resume(input), lost)
    assert.isEmpty(await sandbox.writer.holds())
  })

  test('quem copia tudo menos a chave do navegador não renova nem encerra nada', async ({
    assert,
  }) => {
    const { issued, browser } = await signInWith(engine, await person())
    const thief = { ...browser, browserKey: newBrowser().browserKey }
    const stolen = refreshInputOf(issued, thief)

    for (const operation of ['refresh', 'resume', 'check'] as const) {
      assert.equal(await codeOf(engine.sessions[operation](stolen)), 'E_SESSION_ENDED')
    }

    const renewed = await engine.sessions.refresh(refreshInputOf(issued, browser))
    assert.equal(await codeOf(engine.sessions.resume(stolen)), 'E_SESSION_ENDED')
    assert.equal(await confirm(renewed, browser.binding), 'ok')
  })

  test('um segredo antigo encerra todas as sessões daquela conta, e só dela', async ({
    assert,
  }) => {
    const [ana, bruno] = [await person(), await person()]
    const phone = await signInWith(engine, ana)
    const computer = await signInWith(engine, ana)
    const other = await signInWith(engine, bruno)
    const input = refreshInputOf(phone.issued, phone.browser)
    await engine.sessions.refresh(input)
    await passRecovery(phone.issued)

    assert.equal(await codeOf(engine.sessions.refresh(input)), 'E_REFRESH_REUSED')

    assert.equal(await confirm(phone.issued, phone.binding), 'E_SESSION_ENDED')
    assert.equal(await confirm(computer.issued, computer.binding), 'E_SESSION_ENDED')
    assert.equal(await confirm(other.issued, other.binding), 'ok')

    const audits = await UserActionAudit.query()
      .where('targetId', ana.id)
      .where('actionType', SystemAction.SESSION_INCIDENT)
    assert.lengthOf(audits, 1)
    const event = await AuthRevocationEvent.findByOrFail('userId', ana.id)
    assert.equal(event.reason, 'REUSED')
    assert.isNotNull(event.cleanupAt)
    assert.equal(await codeOf(signInWith(engine, ana)), 'ok', 'a conta foi liberada')
  })

  test('uma queda depois do bloqueio é concluída pela conciliação, uma vez só', async ({
    assert,
  }) => {
    const user = await person()
    const { issued, binding, browser } = await signInWith(engine, user)
    // NOTE: escritor avisado do reuso, processo morto antes do banco
    const input = refreshInputOf(issued, browser)
    await engine.sessions.refresh(input)
    await passRecovery(issued)
    const stuck = engine.replica()
    stuck.incidents.revokeAll = async () => {
      throw new Error('processo morto')
    }
    await assert.rejects(() => stuck.sessions.refresh(input), 'processo morto')
    assert.equal(await codeOf(signInWith(engine, user)), 'E_REVOCATION_PENDING')

    assert.equal(await engine.incidents.reconcile(), 1)

    const event = await AuthRevocationEvent.findByOrFail('userId', user.id)
    assert.equal(event.reason, 'RECOVERED')
    assert.equal(await confirm(issued, binding), 'E_SESSION_ENDED')
    const again = await signInWith(engine, user)
    await engine.incidents.reconcile()
    assert.equal(await confirm(again.issued, again.binding), 'ok', 'o login novo não é afetado')
    const events = await AuthRevocationEvent.query().where('userId', user.id)
    assert.lengthOf(events, 1)
  })

  test('sem o banco, o incidente não é dado como encerrado', async ({ assert }) => {
    const user = await person()
    const { issued, binding, browser } = await signInWith(engine, user)
    const input = refreshInputOf(issued, browser)
    await engine.sessions.refresh(input)
    await passRecovery(issued)
    const original = db.transaction
    db.transaction = (async () => {
      throw new Error('banco fora do ar')
    }) as typeof db.transaction
    try {
      assert.equal(await codeOf(engine.sessions.refresh(input)), 'E_REVOCATION_PENDING')
    } finally {
      db.transaction = original
    }
    assert.equal(await codeOf(engine.sessions.refresh(input)), 'E_REVOCATION_PENDING')
    assert.equal(await engine.incidents.reconcile(), 1)
    assert.equal(await confirm(issued, binding), 'E_SESSION_ENDED')
  })

  test('encerrar uma sessão não mexe nas outras; encerrar todas, sim', async ({ assert }) => {
    const user = await person()
    const [first, second, third] = [
      await signInWith(engine, user),
      await signInWith(engine, user),
      await signInWith(engine, user),
    ]
    const logout = { reason: SessionRevocationReason.LOGOUT, familyId: first.issued.session.fid }

    await db.transaction(async (trx) => {
      assert.equal(await engine.sessions.end(user.id, logout, trx), 1)
      assert.equal(await engine.sessions.end(user.id, logout, trx), 0, 'repetir não é erro')
    })
    assert.equal(await confirm(first.issued, first.binding), 'E_SESSION_ENDED')
    assert.equal(await confirm(second.issued, second.binding), 'ok')

    await db.transaction((trx) =>
      engine.sessions.end(user.id, { reason: SessionRevocationReason.LOGOUT_ALL }, trx)
    )
    for (const { issued, binding, browser } of [second, third]) {
      assert.equal(await confirm(issued, binding), 'E_SESSION_ENDED')
      assert.equal(
        await codeOf(engine.sessions.refresh(refreshInputOf(issued, browser))),
        'E_SESSION_ENDED'
      )
    }
  })

  test('sem o escritor, a sessão continua valendo, mas não há login, refresh nem saída', async ({
    assert,
    cleanup,
  }) => {
    const { host, port } = refreshWriterConnection
    const proxy = await FaultProxy.start({ host: host!, port: port! })
    cleanup(() => proxy.refuse())
    const isolated = sessionEngine(sandbox, {
      writer: sandbox.replica({ host: '127.0.0.1', port: proxy.port }),
    })
    const user = await person()
    const { issued, binding, browser } = await signInWith(engine, user)
    await proxy.refuse()

    assert.equal(await codeOf(signInWith(isolated, user)), 'E_AUTH_UNAVAILABLE')
    assert.equal(
      await codeOf(isolated.sessions.refresh(refreshInputOf(issued, browser))),
      'E_AUTH_UNAVAILABLE'
    )
    const logoutAll = db.transaction((trx) =>
      isolated.sessions.end(user.id, { reason: SessionRevocationReason.LOGOUT_ALL }, trx)
    )
    assert.equal(await codeOf(logoutAll), 'E_AUTH_UNAVAILABLE')
    assert.equal(await confirm(issued, binding), 'ok', 'a saída desfeita não encerra nada')
    assert.lengthOf(await AuthSession.query().where('userId', user.id), 1)
  })

  test('a confirmação recusa outro navegador, conta desativada, papel trocado e sessão vencida', async ({
    assert,
  }) => {
    const user = await person()
    const { issued, binding } = await signInWith(engine, user)
    const principal = await principalOf(issued, binding)
    const check = (changes = {}, proof = binding) =>
      codeOf(engine.authority.confirm({ ...principal, ...changes }, proof))

    assert.equal(await check(), 'ok')
    assert.equal(await check({}, newBrowser().binding), 'E_SESSION_ENDED')
    assert.equal(await check({ writerEpoch: 'outra' }), 'E_SESSION_ENDED')
    assert.equal(await check({ accessExpiresAt: issued.session.loginAt }), 'E_SESSION_ENDED')

    const changes: Partial<User>[] = [
      { membershipStatus: MembershipStatus.INACTIVE },
      { membershipStatus: MembershipStatus.ACTIVE, role: UserRole.ADMIN },
    ]
    for (const change of changes) {
      await user.merge(change).save()
      assert.equal(await check(), 'E_SESSION_ENDED')
    }
    // NOTE: missionário sem cadastro aprovado, mesmo com o papel certo no token
    await user.merge({ role: UserRole.MISSIONARY }).save()
    assert.equal(await check({ role: UserRole.MISSIONARY }), 'E_SESSION_ENDED')
  })

  test('uma escrita e uma revogação simultâneas têm uma ordem: a escrita nunca vem depois', async ({
    assert,
  }) => {
    const user = await person()
    const { issued, binding } = await signInWith(engine, user)
    const principal = await principalOf(issued, binding)

    const revocation = await db.transaction()
    await User.query({ client: revocation }).where('id', user.id).forUpdate().firstOrFail()
    let finished = false
    const write = codeOf(
      db.transaction((trx) => engine.authority.confirmWithin(principal, binding, trx))
    ).finally(() => (finished = true))
    // NOTE: a escrita só pode estar esperando a trava, vista pelo próprio banco
    for (;;) {
      const { rows } = await db.rawQuery(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FOR KEY SHARE%'"
      )
      if (rows.length > 0) break
    }
    assert.isFalse(finished)

    const change = { reason: SessionRevocationReason.IDENTITY_CHANGED }
    await engine.sessions.end(user.id, change, revocation)
    await revocation.commit()
    assert.equal(await write, 'E_SESSION_ENDED')
  })

  test('duas escritas da mesma pessoa não esperam uma pela outra', async ({ assert }) => {
    const user = await person()
    const { issued, binding } = await signInWith(engine, user)
    const principal = await principalOf(issued, binding)

    const first = await db.transaction()
    await engine.authority.confirmWithin(principal, binding, first)
    await db.transaction((trx) => engine.authority.confirmWithin(principal, binding, trx))
    await first.commit()
    assert.isTrue(first.isCompleted)
  })
})
