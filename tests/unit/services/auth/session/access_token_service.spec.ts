import { ACCESS_TTL_SECONDS } from '#constants/auth_session'
import { UserRole } from '#enums/user/user_role'
import { AccessTokenService } from '#services/auth/session/access_token_service'
import { parseAccessTokenConfig } from '#services/auth/session/session_config'
import { newBrowser, randomSigningKey, testTokenConfig } from '#tests/helpers/session_engine_helper'
import type { AccessTokenSubject } from '#types/services/auth/session'
import { test } from '@japa/runner'
import { SignJWT, jwtVerify } from 'jose'
import { randomUUID } from 'node:crypto'

const now = () => Math.floor(Date.now() / 1000)

const subjectOf = (overrides: Partial<AccessTokenSubject> = {}): AccessTokenSubject => ({
  userId: randomUUID(),
  role: UserRole.SUPPORTER,
  familyId: randomUUID(),
  contextId: randomUUID(),
  ...newBrowser(),
  loginAt: now() - 60,
  idleExpiresAt: now() + 604_800,
  absoluteExpiresAt: now() + 7_776_000,
  ...overrides,
})

test.group('AccessTokenService - emissão', () => {
  test('vale 90 minutos, mas nunca passa do fim da sessão', async ({ assert }) => {
    const tokens = new AccessTokenService(testTokenConfig())
    const issuedAt = now()

    const full = await tokens.issue(subjectOf(), issuedAt)
    assert.equal(full.accessExpiresAt, issuedAt + ACCESS_TTL_SECONDS)

    const idle = await tokens.issue(subjectOf({ idleExpiresAt: issuedAt + 30 }), issuedAt)
    assert.equal(idle.accessExpiresAt, issuedAt + 30)
    const cap = await tokens.issue(subjectOf({ absoluteExpiresAt: issuedAt + 10 }), issuedAt)
    assert.equal(cap.accessExpiresAt, issuedAt + 10)
    await assert.rejects(() => tokens.issue(subjectOf({ idleExpiresAt: issuedAt }), issuedAt))
    await assert.rejects(() => tokens.issue(subjectOf({ loginAt: issuedAt + 1 }), issuedAt))
  })

  test('carrega só identificadores: nenhum dado pessoal nem segredo', async ({ assert }) => {
    const config = testTokenConfig()
    const { accessToken } = await new AccessTokenService(config).issue(subjectOf(), now())
    const { protectedHeader, payload } = await jwtVerify(accessToken, config.keys.get('atual')!)

    assert.deepEqual(protectedHeader, {
      alg: 'HS256',
      typ: 'at+jwt',
      kid: 'atual',
    })
    assert.sameMembers(Object.keys(payload), [
      ...['iss', 'aud', 'sub', 'jti', 'iat', 'exp'],
      ...['fid', 'ctx', 'bnd', 'browser_jkt', 'channel', 'role', 'writerEpoch'],
    ])
  })
})

test.group('AccessTokenService - conferência', () => {
  test('aceita o próprio token e devolve quem faz o pedido', async ({ assert }) => {
    const tokens = new AccessTokenService(testTokenConfig())
    const subject = subjectOf({ role: UserRole.ADMIN })
    const { accessToken, accessExpiresAt } = await tokens.issue(subject, now())

    assert.deepEqual(await tokens.verify(accessToken, subject), {
      ok: true,
      principal: {
        id: subject.userId,
        browserKey: subject.browserKey,
        role: UserRole.ADMIN,
        familyId: subject.familyId,
        contextId: subject.contextId,
        writerEpoch: 'epoca-1',
        accessExpiresAt,
      },
    })
  })

  test('recusa um token de outro navegador, outra tela, outra época ou outra chave', async ({
    assert,
  }) => {
    const keysJson = JSON.stringify({ atual: randomSigningKey() })
    const tokens = new AccessTokenService(testTokenConfig({ keysJson }))
    const subject = subjectOf()
    const { accessToken } = await tokens.issue(subject, now())
    const invalid = { ok: false, reason: 'invalid' }

    assert.deepEqual(
      await tokens.verify(accessToken, { ...subject, binding: newBrowser().binding }),
      invalid
    )
    assert.deepEqual(await tokens.verify(accessToken, { ...subject, contextId: randomUUID() }), {
      ok: false,
      reason: 'context_changed',
    })
    const others = [
      testTokenConfig(),
      testTokenConfig({ keysJson, writerEpoch: 'epoca-2' }),
      testTokenConfig({ keysJson, issuer: 'outro' }),
      testTokenConfig({ keysJson, audience: 'outro' }),
    ]
    for (const config of others) {
      assert.deepEqual(await new AccessTokenService(config).verify(accessToken, subject), invalid)
    }
  })

  test('um token vencido só é reconhecido como vencido no próprio navegador', async ({
    assert,
  }) => {
    const tokens = new AccessTokenService(testTokenConfig())
    const subject = subjectOf({ loginAt: now() - 10_000 })
    const { accessToken } = await tokens.issue(subject, now() - ACCESS_TTL_SECONDS)

    assert.deepEqual(await tokens.verify(accessToken, subject), { ok: false, reason: 'expired' })
    assert.deepEqual(
      await tokens.verify(accessToken, { ...subject, binding: newBrowser().binding }),
      {
        ok: false,
        reason: 'invalid',
      }
    )
  })

  test('recusa um token bem assinado com {$self}')
    .with(['tipo comum', 'validade longa', 'emissão no futuro', 'papel inventado', 'sem canal'])
    .run(async ({ assert }, problem) => {
      const config = testTokenConfig()
      const subject = subjectOf()
      const iat = problem === 'emissão no futuro' ? now() + 30 : now()
      const token = await new SignJWT({
        fid: subject.familyId,
        ctx: subject.contextId,
        bnd: subject.binding.toString('base64url'),
        role: problem === 'papel inventado' ? 'ROOT' : subject.role,
        writerEpoch: 'epoca-1',
        ...(problem !== 'sem canal' && { channel: 'web' }),
      })
        .setProtectedHeader({
          alg: 'HS256',
          typ: problem === 'tipo comum' ? 'JWT' : 'at+jwt',
          kid: 'atual',
        })
        .setIssuer(config.issuer)
        .setAudience(config.audience)
        .setSubject(subject.userId)
        .setJti(randomUUID())
        .setIssuedAt(iat)
        .setExpirationTime(iat + ACCESS_TTL_SECONDS + (problem === 'validade longa' ? 1 : 0))
        .sign(config.keys.get('atual')!)

      const result = await new AccessTokenService(config).verify(token, subject)
      assert.deepEqual(result, { ok: false, reason: 'invalid' })
    })

  test('durante a troca de chave, a antiga ainda vale e a nova assina', async ({ assert }) => {
    const [oldKey, newKey] = [randomSigningKey(), randomSigningKey()]
    const before = new AccessTokenService(
      testTokenConfig({ keysJson: JSON.stringify({ k1: oldKey }), activeKid: 'k1' })
    )
    const rotated = testTokenConfig({
      keysJson: JSON.stringify({ k1: oldKey, k2: newKey }),
      activeKid: 'k2',
    })
    const after = new AccessTokenService(rotated)
    const subject = subjectOf()

    const old = await before.issue(subject, now())
    const fresh = await after.issue(subject, now())

    assert.containsSubset(await after.verify(old.accessToken, subject), { ok: true })
    const { protectedHeader } = await jwtVerify(fresh.accessToken, rotated.keys.get('k2')!)
    assert.equal(protectedHeader.kid, 'k2')
  })
})

test.group('Configuração das chaves de sessão', () => {
  const valid = {
    keysJson: JSON.stringify({ k1: randomSigningKey() }),
    activeKid: 'k1',
    issuer: 'api',
    audience: 'site',
    writerEpoch: 'epoca-1',
  }
  const repeated = randomSigningKey()

  test('recusa {name}')
    .with([
      { name: 'chaves ausentes', change: { keysJson: undefined } },
      { name: 'um texto que não é JSON', change: { keysJson: 'segredo' } },
      { name: 'uma lista', change: { keysJson: '[]' } },
      { name: 'uma chave curta', change: { keysJson: JSON.stringify({ k1: 'YWJj' }) } },
      {
        name: 'uma frase de 32 letras',
        change: { keysJson: JSON.stringify({ k1: 'uma senha comum de 32 caracteres' }) },
      },
      {
        name: 'uma chave sem entropia',
        change: { keysJson: JSON.stringify({ k1: Buffer.alloc(32).toString('base64url') }) },
      },
      {
        name: 'chaves repetidas',
        change: { keysJson: JSON.stringify({ k1: repeated, k2: repeated }) },
      },
      { name: 'um kid ativo desconhecido', change: { activeKid: 'k9' } },
      { name: 'emissor ausente', change: { issuer: '  ' } },
      { name: 'destinatário ausente', change: { audience: undefined } },
      { name: 'época fora do formato', change: { writerEpoch: 'Época 1' } },
    ])
    .run(({ assert }, { change }) => {
      assert.throws(() => parseAccessTokenConfig({ ...valid, ...change }))
      assert.doesNotThrow(() => parseAccessTokenConfig(valid))
    })

  test('o erro nunca mostra um trecho das chaves', ({ assert }) => {
    try {
      parseAccessTokenConfig({ ...valid, keysJson: '{"k1":"segredo-exposto' })
    } catch (error) {
      assert.notInclude(String(error), 'segredo')
    }
  })
})
