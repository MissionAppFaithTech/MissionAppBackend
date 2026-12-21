import EnvelopeReplayStoreUnavailableException from '#exceptions/shared/envelope_replay_store_unavailable_exception'
import { SecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import type { JtiReplayStore } from '#services/shared/crypto/security_envelope_service'
import { test } from '@japa/runner'
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose'
import type { JWK } from 'jose'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'

function createRsaPrivateKeyBase64(modulusLength = 2048): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  return Buffer.from(privateKey, 'utf8').toString('base64')
}

async function sealRawJwe(params: {
  jwk: JWK
  header: Record<string, unknown>
  body: Record<string, unknown>
}): Promise<string> {
  const josePub = await importJWK(params.jwk, 'RSA-OAEP-256')
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(params.body)))
    .setProtectedHeader(params.header as { alg: string; enc: string })
    .encrypt(josePub)
}

test.group('SecurityEnvelopeService (anti-MITM, anti-replay jti e defesas adversariais)', () => {
  test('publica JWK RSA-OAEP-256 com spkiSha256 verificável e abre envelope válido', async ({
    assert,
  }) => {
    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
    })

    const pub = await service.publicKeyDescriptor()
    assert.equal(pub.alg, 'RSA-OAEP-256')
    assert.equal(pub.enc, 'A256GCM')
    assert.match(pub.kid, /^[0-9a-f]{16}$/)
    assert.match(pub.spkiSha256, /^[0-9a-f]{64}$/)

    const subtleKey = await crypto.subtle.importKey(
      'jwk',
      pub.jwk,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      true,
      ['encrypt']
    )
    const exportedSpki = await crypto.subtle.exportKey('spki', subtleKey)
    const computedPin = createHash('sha256').update(Buffer.from(exportedSpki)).digest('hex')
    assert.equal(computedPin, pub.spkiSha256)

    const now = Math.floor(Date.now() / 1000)
    const jwe = await sealRawJwe({
      jwk: pub.jwk,
      header: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid, typ: 'missionapp-pii+jwe' },
      body: {
        purpose: 'missionary.identity.update',
        jti: randomUUID(),
        iat: now,
        exp: now + 300,
        data: { identityType: 'CPF', identityDocument: '52998224725' },
      },
    })

    const unsealed = await service.unseal<{ identityType: string; identityDocument: string }>(
      jwe,
      'missionary.identity.update'
    )
    assert.deepEqual(unsealed, { identityType: 'CPF', identityDocument: '52998224725' })

    // Reenvio (replay) do MESMO JWE válido é rejeitado imediatamente pelo controle de jti
    await assert.rejects(
      () => service.unseal(jwe, 'missionary.identity.update'),
      /já utilizado|replay/i
    )
  })

  test('falha fechado com 503 quando store anti-replay está indisponível em modo produção', async ({
    assert,
  }) => {
    const brokenStore: JtiReplayStore = {
      async consume() {
        throw new Error('Dragonfly connection refused')
      },
    }

    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
      replayStore: brokenStore,
      failClosedOnReplayStoreError: true,
    })
    const pub = await service.publicKeyDescriptor()
    const now = Math.floor(Date.now() / 1000)
    const jwe = await sealRawJwe({
      jwk: pub.jwk,
      header: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid, typ: 'missionapp-pii+jwe' },
      body: {
        purpose: 'auth.login',
        jti: randomUUID(),
        iat: now,
        exp: now + 300,
        data: { login: 'a@b.com', password: 'secret' },
      },
    })

    let caught: unknown = null
    try {
      await service.unseal(jwe, 'auth.login')
    } catch (error) {
      caught = error
    }
    assert.instanceOf(caught, EnvelopeReplayStoreUnavailableException)
    assert.equal((caught as EnvelopeReplayStoreUnavailableException).status, 503)
  })

  test('rejeita chave privada RSA < 2048 bits, typ ausente/errado, Array em data, jti ausente/curto, TTL excessivo, clock skew e bit-flipping', async ({
    assert,
  }) => {
    // Chave privada RSA 1024-bit rejeitada no construtor
    assert.throws(
      () =>
        new SecurityEnvelopeService({ primaryPrivateKeyBase64: createRsaPrivateKeyBase64(1024) }),
      /2048 bits/
    )

    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
    })
    const pub = await service.publicKeyDescriptor()
    const now = Math.floor(Date.now() / 1000)
    const validHeader = {
      alg: 'RSA-OAEP-256',
      enc: 'A256GCM',
      kid: pub.kid,
      typ: 'missionapp-pii+jwe',
    }

    const invalidCases: Array<{ label: string; jwe: Promise<string> }> = [
      {
        label: 'purpose trocado',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'account.email.update',
            jti: randomUUID(),
            iat: now,
            exp: now + 300,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'expirado',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now - 600,
            exp: now - 10,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'iat no futuro acima do clock skew',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now + 180,
            exp: now + 400,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'TTL excessivo (> 600s)',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now,
            exp: now + 3600,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'typ ausente',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid },
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now,
            exp: now + 300,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'typ incorreto',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid, typ: 'JWT' },
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now,
            exp: now + 300,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'jti ausente',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: { purpose: 'missionary.identity.update', iat: now, exp: now + 300, data: { x: 1 } },
        }),
      },
      {
        label: 'jti curto (< 16 chars)',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'missionary.identity.update',
            jti: 'short',
            iat: now,
            exp: now + 300,
            data: { x: 1 },
          },
        }),
      },
      {
        label: 'data é Array em vez de objeto simples',
        jwe: sealRawJwe({
          jwk: pub.jwk,
          header: validHeader,
          body: {
            purpose: 'missionary.identity.update',
            jti: randomUUID(),
            iat: now,
            exp: now + 300,
            data: ['a', 'b'],
          },
        }),
      },
    ]

    for (const testCase of invalidCases) {
      const jwe = await testCase.jwe
      await assert.rejects(
        () => service.unseal(jwe, 'missionary.identity.update'),
        /Envelope criptografado inválido/
      )
    }

    // Bit-flipping em cada uma das 5 partes do JWE
    const validJwe = await sealRawJwe({
      jwk: pub.jwk,
      header: validHeader,
      body: {
        purpose: 'missionary.identity.update',
        jti: randomUUID(),
        iat: now,
        exp: now + 300,
        data: { ok: true },
      },
    })
    const segments = validJwe.split('.')
    for (let i = 0; i < segments.length; i++) {
      const mutated = [...segments]
      const buf = Buffer.from(mutated[i], 'base64url')
      buf[0] ^= 0xff
      mutated[i] = buf.toString('base64url')
      await assert.rejects(
        () => service.unseal(mutated.join('.'), 'missionary.identity.update'),
        /Envelope criptografado inválido/
      )
    }
  })

  test('suporta rotação sem downtime via previousPrivateKeysBase64', async ({ assert }) => {
    const oldKey = createRsaPrivateKeyBase64()
    const newKey = createRsaPrivateKeyBase64()

    const oldService = new SecurityEnvelopeService({ primaryPrivateKeyBase64: oldKey })
    const oldPub = await oldService.publicKeyDescriptor()
    const now = Math.floor(Date.now() / 1000)

    const jweSealedWithOld = await sealRawJwe({
      jwk: oldPub.jwk,
      header: { alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: oldPub.kid, typ: 'missionapp-pii+jwe' },
      body: {
        purpose: 'missionary.work_address.update',
        jti: randomUUID(),
        iat: now,
        exp: now + 300,
        data: { zip: '01310-100', district: 'Bela Vista' },
      },
    })

    const rotatedService = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: newKey,
      previousPrivateKeysBase64: [oldKey],
    })

    const unsealed = await rotatedService.unseal<{ zip: string; district: string }>(
      jweSealedWithOld,
      'missionary.work_address.update'
    )
    assert.deepEqual(unsealed, { zip: '01310-100', district: 'Bela Vista' })
  })

  test('sealForClient cifra apenas para chave RSA 2048–4096 bits com expoente seguro e bloqueia chaves DoS/fracas', async ({
    assert,
  }) => {
    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
    })

    // 1. Chave válida 2048-bit -> sela com typ + jti
    const { publicKey, privateKey } = await generateKeyPair('RSA-OAEP-256')
    const clientPublicJwk = await exportJWK(publicKey)

    const sealed = await service.sealForClient(
      clientPublicJwk,
      { email: 'privado@missao.org', phoneNumber: '+5511999990000' },
      'account.profile.read'
    )

    assert.notInclude(sealed, 'privado@missao.org')
    assert.notInclude(sealed, '+5511999990000')

    const { plaintext, protectedHeader } = await compactDecrypt(sealed, privateKey)
    assert.equal(protectedHeader.typ, 'missionapp-pii+jwe')
    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as {
      purpose: string
      jti: string
      data: { email: string; phoneNumber: string }
    }
    assert.equal(parsed.purpose, 'account.profile.read')
    assert.isAtLeast(parsed.jti.length, 16)
    assert.deepEqual(parsed.data, {
      email: 'privado@missao.org',
      phoneNumber: '+5511999990000',
    })

    // 2. Rejeita chave RSA fraca (< 2048 bits)
    await assert.rejects(
      () =>
        service.sealForClient(
          { kty: 'RSA', n: randomBytes(128).toString('base64url'), e: 'AQAB' },
          { a: 1 },
          'account.profile.read'
        ),
      /2048 bits/
    )

    // 3. Rejeita chave RSA gigante (> 4096 bits — proteção anti-DoS de CPU)
    await assert.rejects(
      () =>
        service.sealForClient(
          { kty: 'RSA', n: randomBytes(1024).toString('base64url'), e: 'AQAB' },
          { a: 1 },
          'account.profile.read'
        ),
      /4096 bits/
    )

    // 4. Rejeita expoentes fracos (e=1, e=3, e=65536 par)
    for (const weakE of ['AQ', 'Aw', Buffer.from([1, 0, 0]).toString('base64url')]) {
      await assert.rejects(
        () =>
          service.sealForClient(
            { kty: 'RSA', n: clientPublicJwk.n, e: weakE },
            { a: 1 },
            'account.profile.read'
          ),
        /65537/
      )
    }
  })
})
