import { SecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import { test } from '@japa/runner'
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose'
import { createHash, generateKeyPairSync } from 'node:crypto'

function createRsaPrivateKeyBase64(): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  return Buffer.from(privateKey, 'utf8').toString('base64')
}

test.group('SecurityEnvelopeService (anti-MITM e BFF não confiável)', () => {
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

    // Simula o browser importando o JWK e verificando o fingerprint SPKI (anti-MITM)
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

    // Simula o browser selando payload confidencial antes de enviar pelo BFF
    const josePub = await importJWK(pub.jwk, 'RSA-OAEP-256')
    const now = Math.floor(Date.now() / 1000)
    const jwe = await new CompactEncrypt(
      new TextEncoder().encode(
        JSON.stringify({
          purpose: 'missionary.identity.update',
          iat: now,
          exp: now + 300,
          data: { identityType: 'CPF', identityDocument: '52998224725' },
        })
      )
    )
      .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid })
      .encrypt(josePub)

    const unsealed = await service.unseal<{ identityType: string; identityDocument: string }>(
      jwe,
      'missionary.identity.update'
    )
    assert.deepEqual(unsealed, { identityType: 'CPF', identityDocument: '52998224725' })
  })

  test('rejeita envelope com purpose trocado (ataque cross-endpoint) ou expirado (replay)', async ({
    assert,
  }) => {
    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
    })
    const pub = await service.publicKeyDescriptor()
    const josePub = await importJWK(pub.jwk, 'RSA-OAEP-256')
    const now = Math.floor(Date.now() / 1000)

    const wrongPurposeJwe = await new CompactEncrypt(
      new TextEncoder().encode(
        JSON.stringify({
          purpose: 'account.email.update',
          iat: now,
          exp: now + 300,
          data: { email: 'novo@exemplo.com' },
        })
      )
    )
      .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid })
      .encrypt(josePub)

    await assert.rejects(
      () => service.unseal(wrongPurposeJwe, 'missionary.identity.update'),
      /Envelope criptografado inválido/
    )

    const expiredJwe = await new CompactEncrypt(
      new TextEncoder().encode(
        JSON.stringify({
          purpose: 'account.email.update',
          iat: now - 600,
          exp: now - 60,
          data: { email: 'novo@exemplo.com' },
        })
      )
    )
      .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid })
      .encrypt(josePub)

    await assert.rejects(
      () => service.unseal(expiredJwe, 'account.email.update'),
      /Envelope criptografado inválido/
    )
  })

  test('suporta rotação sem downtime via previousPrivateKeysBase64', async ({ assert }) => {
    const oldKey = createRsaPrivateKeyBase64()
    const newKey = createRsaPrivateKeyBase64()

    const oldService = new SecurityEnvelopeService({ primaryPrivateKeyBase64: oldKey })
    const oldPub = await oldService.publicKeyDescriptor()
    const joseOldPub = await importJWK(oldPub.jwk, 'RSA-OAEP-256')
    const now = Math.floor(Date.now() / 1000)

    const jweSealedWithOld = await new CompactEncrypt(
      new TextEncoder().encode(
        JSON.stringify({
          purpose: 'missionary.work_address.update',
          iat: now,
          exp: now + 300,
          data: { zip: '01310-100', district: 'Bela Vista' },
        })
      )
    )
      .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: oldPub.kid })
      .encrypt(joseOldPub)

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

  test('sealForClient cifra resposta confidencial apenas para a chave efêmera do browser', async ({
    assert,
  }) => {
    const service = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: createRsaPrivateKeyBase64(),
    })

    // Browser gera par efêmero em memória
    const { publicKey, privateKey } = await generateKeyPair('RSA-OAEP-256')
    const clientPublicJwk = await exportJWK(publicKey)

    const sealed = await service.sealForClient(
      clientPublicJwk,
      { email: 'privado@missao.org', phoneNumber: '+5511999990000' },
      'account.profile.read'
    )

    assert.notInclude(sealed, 'privado@missao.org')
    assert.notInclude(sealed, '+5511999990000')

    // Somente a chave privada efêmera do browser abre o envelope
    const { plaintext } = await compactDecrypt(sealed, privateKey)
    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as {
      purpose: string
      data: { email: string; phoneNumber: string }
    }
    assert.equal(parsed.purpose, 'account.profile.read')
    assert.deepEqual(parsed.data, {
      email: 'privado@missao.org',
      phoneNumber: '+5511999990000',
    })
  })
})
