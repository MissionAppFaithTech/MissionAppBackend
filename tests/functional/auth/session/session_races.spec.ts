import { SESSION_PURGE_BATCH } from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { purgeAuthSessions } from '#jobs/auth/purge_auth_sessions_job'
import AuthSession from '#models/auth_session'
import FinancialConfig from '#models/financial_config'
import Missionary from '#models/missionary'
import User from '#models/user'
import { createTestUser } from '#tests/functional/auth/helpers'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { clearRateLimits } from '#tests/functional/rate_limit/helpers'
import { expireAccess, newBrowserBinding, refreshAs } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import { BROWSER_BINDING_HEADER } from '#utils/browser_binding'
import { settleAll } from '#utils/settle_all'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { randomBytes, randomUUID } from 'node:crypto'

const urlOf = (name: string) => router.builder().make(name)!
const ROUNDS = 6

type Session = { issued: IssuedSession; binding: string }

// NOTE: sem transação global: ela prende uma única conexão e serializaria os pedidos,
// escondendo as corridas. O grupo apaga o que cria.
test.group('Sessões - corridas com gravações (ADR-0049)', (group) => {
  const userIds: string[] = []
  group.each.setup(() => clearRateLimits())
  group.teardown(async () => {
    const missionaries = await Missionary.query().whereIn('userId', userIds)
    const ids = missionaries.map(({ id }) => id)
    await FinancialConfig.query().whereIn('missionaryId', ids).delete()
    await Missionary.query().whereIn('id', ids).delete()
    await User.query().whereIn('id', userIds).delete()
  })

  async function missionaryWithSession(client: ApiClient) {
    const account = await createActiveMissionary()
    userIds.push(account.user.id)
    const binding = newBrowserBinding()
    const response = await client
      .post(urlOf('v1.auth.access_tokens.store'))
      .header(BROWSER_BINDING_HEADER, binding)
      .json({ login: account.user.email, password: account.password })
    const { data: issued } = response.body() as { data: IssuedSession }
    return { ...account, session: { issued, binding } }
  }

  const savePix = (client: ApiClient, { issued, binding }: Session, password: string) =>
    client
      .patch(urlOf('v1.missionary.donation_settings.update'))
      .header(BROWSER_BINDING_HEADER, binding)
      .bearerToken(issued.accessToken)
      .json({
        revision: 0,
        currentPassword: password,
        pix: { keyType: 'EMAIL', key: `pix_${randomUUID()}@example.com` },
      })

  test('mudar o Pix e renovar ao mesmo tempo: os dois dão certo', async ({ client, assert }) => {
    for (let round = 0; round < ROUNDS; round++) {
      const { session, password } = await missionaryWithSession(client)
      await expireAccess(session.issued)

      const [pix, refresh] = await settleAll([
        savePix(client, session, password),
        refreshAs(client, session.issued, session.binding),
      ])

      assert.equal(pix.status(), 200, JSON.stringify(pix.body()))
      assert.equal(refresh.status(), 200)
    }
  }).timeout(30_000)

  test('mudar o Pix e encerrar todas as sessões: o Pix nunca é salvo depois', async ({
    client,
    assert,
  }) => {
    for (let round = 0; round < ROUNDS; round++) {
      const { session, password, missionary } = await missionaryWithSession(client)
      const { issued, binding } = session

      const [pix, ended] = await settleAll([
        savePix(client, session, password),
        client
          .delete(urlOf('v1.auth.all_sessions.destroy'))
          .header(BROWSER_BINDING_HEADER, binding)
          .bearerToken(issued.accessToken),
      ])

      assert.equal(ended.status(), 204)
      assert.include([200, 401], pix.status(), JSON.stringify(pix.body()))
      const config = await FinancialConfig.findBy('missionaryId', missionary.id)
      const { revokedAt } = await AuthSession.findOrFail(issued.session.fid)
      if (pix.status() === 401) assert.isNull(config)
      else assert.isTrue(config!.updatedAt <= revokedAt!)
    }
  }).timeout(30_000)
})

test.group('Sessões - limpeza (ADR-0049)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('apaga as vencidas e as encerradas há mais de 30 dias, em lotes', async ({ assert }) => {
    const { user } = await createTestUser()
    const now = DateTime.now().startOf('second')
    const build = (startedAt: DateTime, revokedAt: DateTime | null = null) => ({
      userId: user.id,
      contextId: randomUUID(),
      channel: 'web' as const,
      proofHash: randomBytes(32),
      browserJkt: randomBytes(32),
      writerEpoch: 'epoca-1',
      startedAt,
      expiresAt: startedAt.plus({ days: 90 }),
      revokedAt,
      revocationReason: revokedAt ? SessionRevocationReason.LOGOUT : null,
    })
    const kept = await AuthSession.createMany([
      build(now),
      build(now.minus({ days: 89 })),
      build(now.minus({ days: 40 }), now.minus({ days: 29 })),
    ])
    await AuthSession.createMany([
      ...Array.from({ length: SESSION_PURGE_BATCH }, () => build(now.minus({ days: 91 }))),
      build(now.minus({ days: 40 }), now.minus({ days: 31 })),
    ])

    const purged = await purgeAuthSessions()

    assert.isAtLeast(purged, SESSION_PURGE_BATCH + 1)
    const left = await AuthSession.query().where('userId', user.id)
    assert.sameMembers(
      left.map(({ id }) => id),
      kept.map(({ id }) => id)
    )
  })
})
