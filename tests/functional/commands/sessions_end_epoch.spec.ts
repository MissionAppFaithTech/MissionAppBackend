import { SESSION_PURGE_BATCH } from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import AuthSession from '#models/auth_session'
import { createTestUser } from '#tests/functional/auth/helpers'
import ace from '@adonisjs/core/services/ace'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import env from '#start/env'
import SessionsEndEpoch from '../../../commands/sessions_end_epoch.ts'

const OLD = 'epoca-antiga'
const CURRENT = env.get('REFRESH_WRITER_EPOCH')!

const run = async (epoch: string) => {
  const command = await ace.create(SessionsEndEpoch, [`--epoch=${epoch}`])
  await command.exec()
  return command
}

test.group('sessions:end-epoch', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  /** Abre `count` sessões de uma conta numa época, direto no banco. */
  async function openSessions(epoch: string, count: number) {
    const { user } = await createTestUser()
    await db.rawQuery(
      `INSERT INTO auth_sessions
         (id, user_id, context_id, channel, proof_hash, browser_jkt, writer_epoch, started_at, expires_at)
       SELECT gen_random_uuid(), ?, gen_random_uuid(), 'web', decode(repeat('00', 32), 'hex'),
              decode(repeat('00', 32), 'hex'), ?, date_trunc('second', now()),
              date_trunc('second', now()) + interval '7776000 seconds'
         FROM generate_series(1, ?)`,
      [user.id, epoch, count]
    )
    return user
  }
  const openIn = async (epoch: string, userId: string) => {
    const open = await AuthSession.query()
      .where({ userId, writerEpoch: epoch })
      .whereNull('revokedAt')
    return open.length
  }

  test('encerra só a época antiga, em lotes, e pode ser repetido', async ({ assert }) => {
    const count = SESSION_PURGE_BATCH * 2 + 1
    const before = await openSessions(OLD, count)
    const now = await openSessions(CURRENT, 2)

    const command = await run(OLD)

    command.assertSucceeded()
    command.assertLog(`[ green(success) ] sessões encerradas: ${count}`)
    assert.equal(await openIn(OLD, before.id), 0)
    assert.equal(await openIn(CURRENT, now.id), 2)
    const ended = await AuthSession.query().where('userId', before.id).firstOrFail()
    assert.equal(ended.revocationReason, SessionRevocationReason.EPOCH_ENDED)

    const again = await run(OLD)
    again.assertSucceeded()
    again.assertLog('[ green(success) ] sessões encerradas: 0')
  })

  test('recusa a época em uso, que derrubaria quem acabou de entrar', async ({ assert }) => {
    const user = await openSessions(CURRENT, 1)
    const command = await run(CURRENT)
    command.assertFailed()
    assert.equal(await openIn(CURRENT, user.id), 1)
  })
})
