import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import AuthLoginAttempt from '#models/auth_login_attempt'
import User from '#models/user'
import { passwordWork } from '#services/auth/password_work'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import MissionaryAgency from '#models/missionary_agency'
import { allowBurst, expectStatus } from '#tests/functional/rate_limit/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import hash from '@adonisjs/core/services/hash'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import type { ApiClient } from '@japa/api-client'
import { signedLogin } from '#tests/helpers/browser_helper'
import { test } from '@japa/runner'
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import env from '#start/env'
import { settleAll } from '#utils/settle_all'

type ErrorBody = { code: string; meta?: { retryAfterSeconds?: number } }

const urlOf = (route: string) => router.builder().make(route)!
const suffix = () => randomBytes(6).toString('hex')

/** Cliente do Knex, para ler o pool de conexões. */
const knexClient = () =>
  db.manager.get('postgres')!.connection!.client!.client as { pool: { numUsed(): number } }

/** Conexões do pool em uso agora. */
const connectionsInUse = () => knexClient().pool.numUsed()

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 1500
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('a condição não aconteceu a tempo')
    await sleep(5)
  }
}

/** Ocupa as 4 vagas de cálculo até `release`, para observar quem espera. */
function occupyAllSlots() {
  const { promise, resolve } = Promise.withResolvers<void>()
  const work = Array.from({ length: 4 }, () => passwordWork.run('sensitive', () => promise))
  return {
    release: async () => {
      resolve()
      await settleAll(work)
    },
  }
}

/** Conta quantos hashes novos são calculados durante `fn`. */
async function countNewHashes(fn: () => Promise<void>): Promise<number> {
  const argon = hash.use('argon')
  const original = argon.make.bind(argon)
  let count = 0
  argon.make = (value) => {
    count += 1
    return original(value)
  }
  try {
    await fn()
    return count
  } finally {
    argon.make = original
  }
}

const supporterPayload = (password: string) => ({
  fullName: 'Pessoa Teste',
  username: `cap_${suffix()}`,
  phoneNumber: '+5511912345678',
  gender: 'FEMALE',
  email: `cap_${suffix()}@example.com`,
  password,
  passwordConfirmation: password,
})

const login = (client: ApiClient, email: string, password: string) =>
  client
    .post(urlOf('v1.auth.access_tokens.store'))
    .header('X-Forwarded-For', uniqueClientIp())
    .json({ login: email, password })

// NOTE: sem transação global: ela seguraria uma conexão durante o teste inteiro,
// e a prova é justamente que ninguém segura conexão enquanto espera
test.group('Capacidade de senhas - fila cheia (ADR-0047)', (group) => {
  const createdUsers: string[] = []
  const createdAgencies: string[] = []

  group.each.setup(() => allowBurst('login_ip'))
  group.each.teardown(async () => {
    await User.query().whereIn('id', createdUsers.splice(0)).delete()
    await MissionaryAgency.query().whereIn('id', createdAgencies.splice(0)).delete()
  })

  async function createUser() {
    const created = await createTestUser()
    createdUsers.push(created.user.id)
    return created
  }

  test('60 logins juntos: 18 seguem, sem conexão na espera, e o resto recebe 503', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createUser()
    const slots = occupyAllSlots()
    const attempts = Array.from({ length: 60 }, (_, index) =>
      login(client, index === 0 ? user.email : `fila_${suffix()}@example.com`, password).then(
        (response) => response
      )
    )

    let settled = 0
    for (const attempt of attempts) void attempt.then(() => (settled += 1))
    await until(() => settled === 42)
    assert.equal(passwordWork.snapshot().running, 4)
    assert.equal(passwordWork.snapshot().waiting, 18)
    assert.equal(connectionsInUse(), 0)

    await slots.release()
    const responses = await settleAll(attempts)
    const refused = responses.filter((response) => response.status() === 503)
    assert.lengthOf(refused, 42)
    for (const response of refused) {
      const body = response.body() as ErrorBody
      assert.equal(body.code, 'E_AUTH_BUSY')
      assert.equal(response.header('retry-after'), String(body.meta!.retryAfterSeconds))
    }
    assert.lengthOf(
      responses.filter((response) => [200, 400].includes(response.status())),
      18
    )
  }).timeout(10_000)

  test('login recusado pela fila não conta como senha errada', async ({ client, assert }) => {
    const { user } = await createUser()
    const slots = occupyAllSlots()

    // Ninguém libera a vaga: o pedido espera o prazo inteiro e é recusado
    const response = await login(client, user.email, randomPassword())
    response.assertStatus(503)
    await slots.release()

    await user.refresh()
    assert.equal(user.loginAttempts, 0)
    assert.isNull(user.lockedAt)
    const attempt = await AuthLoginAttempt.findByOrFail('userId', user.id)
    assert.equal(attempt.status, CredentialAttemptStatus.CANCELLED)
  }).timeout(10_000)

  test('cadastro de missionário espera a vaga sem abrir a transação', async ({
    client,
    assert,
  }) => {
    const { user: owner } = await createUser()
    const agency = await MissionaryAgency.create({
      name: `Agência ${suffix()}`,
      phoneNumber: '+5511999999999',
      userId: owner.id,
    })
    createdAgencies.push(agency.id)
    const payload = {
      ...supporterPayload(randomPassword()),
      birthDate: '1990-05-10',
      missionaryAgencyId: agency.id,
    }

    const slots = occupyAllSlots()
    const pending = client
      .post(urlOf('v1.missionary_accounts.store'))
      .header('X-Forwarded-For', uniqueClientIp())
      .json(payload)
      .then((response) => response)
    await until(() => passwordWork.snapshot().waiting === 1)
    assert.equal(connectionsInUse(), 0)

    await slots.release()
    const created = await pending
    created.assertStatus(201)
    const saved = await User.findByOrFail('username', payload.username)
    createdUsers.unshift(saved.id)
    // Senha certa: só falta a aprovação
    await expectStatus(login(client, payload.email, payload.password), 403)
  }).timeout(10_000)

  test('quem fecha a conexão na espera sai da fila', async ({ assert }) => {
    const { user, password } = await createUser()
    const slots = occupyAllSlots()

    const request = await signedLogin(await getSecurityEnvelopeService().publicKeyDescriptor(), {
      login: user.email,
      password,
    })
    const connection = new AbortController()
    const pending = fetch(
      new URL(urlOf('v1.auth.access_tokens.store'), `http://${env.get('HOST')}:${env.get('PORT')}`),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...request.headers },
        body: JSON.stringify(request.body),
        signal: connection.signal,
      }
    ).catch(() => 'cancelado')
    await until(() => passwordWork.snapshot().waiting === 1)

    connection.abort()
    assert.equal(await pending, 'cancelado')
    await until(() => passwordWork.snapshot().waiting === 0)
    assert.equal(passwordWork.snapshot().running, 4)
    await slots.release()
  })
})

test.group('Capacidade de senhas - um cálculo por senha nova (ADR-0047)', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('cadastro de apoiador calcula um hash e a senha funciona', async ({ client, assert }) => {
    const payload = supporterPayload(randomPassword())

    const hashes = await countNewHashes(async () => {
      const response = await client.post(urlOf('v1.account.store')).json(payload)
      response.assertStatus(201)
    })

    assert.equal(hashes, 1)
    await expectStatus(login(client, payload.email, payload.password), 200)
  })

  test('trocar a senha calcula um hash, vale a nova e não a antiga', async ({ client, assert }) => {
    const { user, password } = await createTestUser()
    const token = await loginAs(client, user, password)
    const newPassword = randomPassword()

    const hashes = await countNewHashes(async () => {
      const response = await client
        .patch(urlOf('v1.account_password.update'))
        .bearerToken(token)
        .json({
          currentPassword: password,
          newPassword,
          newPasswordConfirmation: newPassword,
        })
      response.assertStatus(200)
    })

    assert.equal(hashes, 1)
    await expectStatus(login(client, user.email, newPassword), 200)
    await expectStatus(login(client, user.email, password), 400)
  })

  test('redefinir a senha calcula um hash; código inválido, nenhum', async ({ client, assert }) => {
    const { user } = await createTestUser()
    const code = randomBytes(32).toString('hex')
    const newPassword = randomPassword()
    user.recoveryPasswordToken = createHash('sha256').update(code).digest('hex')
    user.recoveryPasswordTokenExpiresAt = DateTime.now().plus({ minutes: 60 })
    await user.save()
    const reset = (token: string) =>
      client
        .patch(urlOf('v1.auth.reset_password.update'))
        .json({ token, newPassword, newPasswordConfirmation: newPassword })

    const wasted = await countNewHashes(async () => {
      await expectStatus(reset(randomBytes(32).toString('hex')), 401)
    })
    assert.equal(wasted, 0)

    const hashes = await countNewHashes(async () => {
      await expectStatus(reset(code), 200)
    })
    assert.equal(hashes, 1)
    await expectStatus(login(client, user.email, newPassword), 200)
  })

  test('o modelo recusa senha em texto claro, para nunca calcular dentro de uma transação', async ({
    assert,
  }) => {
    const { user } = await createTestUser()
    user.passwordHash = randomPassword()

    await assert.rejects(() => user.save(), /PreparedPassword/)
  })
})
