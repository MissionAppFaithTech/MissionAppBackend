import { createTestUser } from '#tests/functional/auth/helpers'
import RefreshToken from '#models/refresh_token'
import User from '#models/user'
import { settleAll } from '#utils/settle_all'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'
import { CompactEncrypt, importJWK } from 'jose'
import type { JWK } from 'jose'
import { randomUUID } from 'node:crypto'

type TokensBody = { data: { accessToken: string; refreshToken: string } }
type EnvelopeKeyBody = { data: { envelopeKey: { kid: string; jwk: JWK } } }

const PARALLEL_REFRESHES = 5

/**
 * ADR-0035: vários refreshes simultâneos com o mesmo token (BFF em várias
 * instâncias) não podem derrubar a sessão nem gerar tokens órfãos.
 *
 * NOTE: sem `wrapInGlobalTransaction` de propósito — a transação global prende
 * uma única conexão e serializaria os pedidos, escondendo a corrida que o
 * `FOR UPDATE` resolve. Cada teste apaga o usuário que criou (cascata nos tokens).
 */
test.group('Auth - refresh concorrente', (group) => {
  const createdUserIds: string[] = []

  group.each.teardown(async () => {
    if (createdUserIds.length > 0) {
      await User.query().whereIn('id', createdUserIds.splice(0)).delete()
    }
  })

  test('refreshes simultâneos com o mesmo token recebem o mesmo sucessor', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    createdUserIds.push(user.id)

    const keyRes = await client.get(router.builder().make('v1.security.envelope_key.show')!)
    keyRes.assertStatus(200)
    const { kid, jwk } = (keyRes.body() as EnvelopeKeyBody).data.envelopeKey
    const publicKey = await importJWK(jwk, 'RSA-OAEP-256')
    const now = Math.floor(Date.now() / 1000)
    const encryptedEnvelope = await new CompactEncrypt(
      new TextEncoder().encode(
        JSON.stringify({
          purpose: 'auth.login',
          jti: randomUUID(),
          iat: now,
          exp: now + 300,
          data: { login: user.email, password },
        })
      )
    )
      .setProtectedHeader({
        alg: 'RSA-OAEP-256',
        enc: 'A256GCM',
        kid,
        typ: 'missionapp-pii+jwe',
      })
      .encrypt(publicKey)

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .header('x-client-type', 'web')
      .json({ encryptedEnvelope } as unknown as { login: string; password: string })
    login.assertStatus(200)
    const rt1 = (login.body() as TokensBody).data.refreshToken

    const responses = await settleAll(
      Array.from({ length: PARALLEL_REFRESHES }, () =>
        client
          .post(router.builder().make('v1.auth.refresh_tokens.store')!)
          .header('x-client-type', 'web')
          .json({ refreshToken: rt1 })
      )
    )

    for (const response of responses) response.assertStatus(200)
    const refreshTokens = new Set(
      responses.map((response) => (response.body() as TokensBody).data.refreshToken)
    )
    assert.equal(refreshTokens.size, 1, 'todos recebem o mesmo refresh token')

    // NOTE: exatamente um sucessor ativo: login (revogado) + 1 emitido na rotação
    const family = await RefreshToken.query().where('userId', user.id)
    assert.lengthOf(family, 2)
    assert.lengthOf(
      family.filter((token) => token.revokedAt === null),
      1
    )
  })
})
