import { MembershipStatus } from '#enums/user/membership_status'
import MissionaryAgency from '#models/missionary_agency'
import SecurityNotification from '#models/security_notification'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { approve, createAdmin, createPendingMissionary } from '#tests/functional/admin/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'

/**
 * NOTE: sem `wrapInGlobalTransaction` de propósito: a transação global prende uma
 * única conexão e serializaria os pedidos. O teste apaga o que criou.
 */
test.group('Administração - aprovações simultâneas', () => {
  test('dois administradores ao mesmo tempo geram uma auditoria e um aviso', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admins = [await createAdmin(), await createAdmin()]
    const { user, missionary, agency } = await createPendingMissionary()
    const userIds = [...admins.map((admin) => admin.user.id), user.id]
    cleanup(async () => {
      const jobs = await searchIndexingQueue.getJobs(['waiting', 'active', 'completed'])
      for (const job of jobs) if ('id' in job.data && job.data.id === user.id) await job.remove()
      await SecurityNotification.query().where('userId', user.id).delete()
      await UserActionAudit.query().where('targetId', user.id).delete()
      await User.query().whereIn('id', userIds).delete()
      await MissionaryAgency.query().where('id', agency.id).delete()
    })
    const sessions: { token: string; password: string }[] = []
    for (const { user: admin, password } of admins) {
      sessions.push({ token: await loginAs(client, admin, password), password })
    }

    const responses = await settleAll(
      [...sessions, ...sessions].map(({ token, password }) =>
        approve(client, token, missionary.id, password)
      )
    )

    assert.deepEqual(
      responses.map((response) => response.status()),
      [204, 204, 204, 204]
    )
    assert.lengthOf(await UserActionAudit.query().where('targetId', user.id), 1)
    assert.lengthOf(await SecurityNotification.query().where('userId', user.id), 1)
    const approved = await User.findOrFail(user.id)
    assert.equal(approved.membershipStatus, MembershipStatus.ACTIVE)
  })
})
