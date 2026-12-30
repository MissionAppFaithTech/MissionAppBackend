import AuthSession from '#models/auth_session'
import User from '#models/user'
import { dragonflyMemory } from '#services/shared/dragonfly_memory'
import optionalCache from '#services/shared/cache/optional_cache'
import { sessionEngine } from '#services/auth/session/session_engine'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { pretendMemory } from '#tests/helpers/dragonfly_memory_helper'
import { expireAccess, refreshAs, siteHeaders } from '#tests/helpers/browser_helper'
import type { IssuedSession } from '#types/services/auth/session'
import hash from '@adonisjs/core/services/hash'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import { test } from '@japa/runner'

const urlOf = (name: string) => router.builder().make(name)!
const codeOf = (response: ApiResponse) => (response.body() as { code?: string }).code
const signIn = (client: ApiClient, login: string, password: string) =>
  client.post(urlOf('v1.auth.access_tokens.store')).json({ login, password })
const sessionOf = (response: ApiResponse) => (response.body() as { data: IssuedSession }).data

/** Conta as senhas calculadas ou conferidas até a limpeza do teste. */
function countPasswords() {
  const argon = hash.use('argon')
  const { make, verify } = argon
  let count = 0
  argon.make = (...args) => ((count += 1), make.apply(argon, args))
  argon.verify = (...args) => ((count += 1), verify.apply(argon, args))
  return { count: () => count, restore: () => void Object.assign(argon, { make, verify }) }
}

test.group('Memória do Dragonfly no limite (ADR-0050)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('ninguém entra nem se cadastra, e nenhuma senha é conferida', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const passwords = countPasswords()
    cleanup(passwords.restore)
    cleanup(pretendMemory('paused'))
    const newPassword = randomPassword()
    const email = 'cadastro.pausado@example.com'

    const refused = [
      await signIn(client, user.email, password),
      await signIn(client, 'ninguem@example.com', password),
      await client.post(urlOf('v1.account.store')).json({
        fullName: 'Pessoa Teste',
        username: 'cadastro_pausado',
        phoneNumber: '+5511912345678',
        gender: 'FEMALE',
        email,
        password: newPassword,
        passwordConfirmation: newPassword,
      }),
    ]

    for (const response of refused) {
      response.assertStatus(503)
      assert.equal(codeOf(response), 'E_AUTH_BUSY')
      response.assertHeader('retry-after', '60')
    }
    assert.equal(passwords.count(), 0)
    assert.isNull(await User.findBy('username', 'cadastro_pausado'))
    await user.refresh()
    assert.equal(user.loginAttempts, 0, 'a recusa não conta como tentativa errada')
  })

  test('quem já entrou renova e sai, e um segredo roubado ainda bloqueia a conta', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const stolen = sessionOf(await signIn(client, user.email, password))
    const leaving = sessionOf(await signIn(client, user.email, password))
    cleanup(pretendMemory('paused'))

    await expireAccess(stolen)
    const renewed = await refreshAs(client, stolen)
    renewed.assertStatus(200)

    const left = await client
      .delete(urlOf('v1.auth.access_tokens.destroy'))
      .headers(siteHeaders(leaving))
      .json({ fid: leaving.session.fid })
    left.assertStatus(204)

    await expireAccess(stolen)
    const reused = await refreshAs(client, stolen)
    reused.assertStatus(401)
    assert.equal(codeOf(reused), 'E_REFRESH_REUSED')
    const open = await AuthSession.query().where('userId', user.id).whereNull('revokedAt')
    assert.isEmpty(open)
  })

  test('a medida vem das duas instâncias de verdade', async ({ assert }) => {
    const { writer } = await sessionEngine()
    for (const usage of [await optionalCache.memoryUsage(), await writer.memoryUsage()]) {
      assert.isAbove(usage.used, 0)
      assert.isAbove(usage.max, usage.used)
    }
    await dragonflyMemory.measure()
    assert.equal(dragonflyMemory.level, 'normal')
  })
})
