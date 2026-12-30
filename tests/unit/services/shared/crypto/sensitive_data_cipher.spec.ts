import { BlindIndex } from '#services/shared/crypto/blind_index'
import { openQueuePayload, sealQueuePayload } from '#services/shared/crypto/queue_payload_cipher'
import { keyFingerprint, SensitiveDataCipher } from '#services/shared/crypto/sensitive_data_cipher'
import { validateCryptoConfiguration } from '#services/shared/crypto/validate_crypto_config'
import encryption from '@adonisjs/core/services/encryption'
import { test } from '@japa/runner'
import { generateKeyPairSync } from 'node:crypto'

const KEY_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const KEY_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
const KEY_C = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
const KEY_D = '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0'
const KEY_PREV = '13579bdf2468ace013579bdf2468ace013579bdf2468ace013579bdf2468ace0'

function rsaPrivateKeyBase64(modulusLength: number): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  return Buffer.from(privateKey, 'utf8').toString('base64')
}

test.group('SensitiveDataCipher, BlindIndex, QueuePayloadCipher & Boot Validation', () => {
  test('cifra com prefixo kid, amarra AAD por entidade/campo e detecta necessidade de rotação', ({
    assert,
  }) => {
    const cipher = new SensitiveDataCipher('financial', 'financial_config', 'missionary-1')
    const encrypted = cipher.encrypt('pixKey', 'contato@missao.org')

    assert.isString(encrypted)
    assert.match(encrypted!, /^k:[0-9a-f]{8}:/)
    assert.notInclude(encrypted!, 'contato@missao.org')
    assert.isFalse(cipher.needsReencryption(encrypted!))
    assert.equal(cipher.decrypt('pixKey', encrypted), 'contato@missao.org')

    // Adulteração de campo (mesmo missionário, outra coluna) falha na tag GCM
    assert.throws(() => cipher.decrypt('agency', encrypted))

    // Adulteração de linha (outro missionário, mesma coluna) falha na tag GCM
    const otherMissionary = new SensitiveDataCipher('financial', 'financial_config', 'missionary-2')
    assert.throws(() => otherMissionary.decrypt('pixKey', encrypted))

    // Adulteração do texto cifrado falha
    const otherEnding = encrypted!.endsWith('AA') ? 'BB' : 'AA'
    const tampered = `${encrypted!.slice(0, -2)}${otherEnding}`
    assert.throws(() => cipher.decrypt('pixKey', tampered))
  })

  test('mantém retrocompatibilidade com ciphertexts legados da ADR-0043 e marca para re-criptografia', ({
    assert,
  }) => {
    const legacyCiphertext = encryption
      .use('financial')
      .encrypt('12345-6', { purpose: 'financial_config:m-legacy:accountNumber' })

    const cipher = new SensitiveDataCipher('financial', 'financial_config', 'm-legacy')
    assert.isTrue(cipher.needsReencryption(legacyCiphertext))
    assert.equal(cipher.decrypt('accountNumber', legacyCiphertext), '12345-6')

    // Ciphertext com kid diferente (chave antiga) também sinaliza rotação
    const oldKidWrapped = `k:00000000:${legacyCiphertext}`
    assert.isTrue(cipher.needsReencryption(oldKidWrapped))
    assert.equal(cipher.decrypt('accountNumber', oldKidWrapped), '12345-6')
  })

  test('null entra e sai como null sem falhar', ({ assert }) => {
    const cipher = new SensitiveDataCipher('financial', 'financial_config', 'm-null')
    assert.isNull(cipher.encrypt('pixKey', null))
    assert.isNull(cipher.decrypt('pixKey', null))
    assert.isFalse(cipher.needsReencryption(null))
  })

  test('BlindIndex gera HMAC-SHA256 determinístico, isolado por domínio e suporta rotação via previousKeys', ({
    assert,
  }) => {
    const oldIndex = new BlindIndex(KEY_PREV)
    const rotatingIndex = new BlindIndex(KEY_A, [KEY_PREV])

    const h1 = rotatingIndex.email('  Missionario@Exemplo.COM  ')
    const h2 = rotatingIndex.email('missionario@exemplo.com')
    assert.equal(h1, h2)
    assert.match(h1, /^[0-9a-f]{64}$/)

    // Durante rotação, emailCandidates inclui o hash da chave ativa e o da anterior
    const candidates = rotatingIndex.emailCandidates('missionario@exemplo.com')
    assert.lengthOf(candidates, 2)
    assert.include(candidates, h1)
    assert.include(candidates, oldIndex.email('missionario@exemplo.com'))

    const docCandidates = rotatingIndex.identityDocumentCandidates('cpf', '12345678909')
    assert.lengthOf(docCandidates, 2)
    assert.include(docCandidates, oldIndex.identityDocument('CPF', '12345678909'))

    // Mesmo texto em domínios distintos produz hashes distintos
    const cpfAsEmail = rotatingIndex.email('12345678909')
    const cpfAsDoc = rotatingIndex.identityDocument('CPF', '12345678909')
    assert.notEqual(cpfAsEmail, cpfAsDoc)

    // Chaves diferentes produzem hashes diferentes
    const otherKeyIndex = new BlindIndex(KEY_B)
    assert.notEqual(h1, otherKeyIndex.email('missionario@exemplo.com'))
  })

  test('QueuePayloadCipher sela payloads BullMQ com KMS e bloqueia adulteração ou troca de fila/job', async ({
    assert,
  }) => {
    const payload = {
      email: 'sigiloso@campo.org',
      resetUrl: 'https://app.missao.org/reset?token=deadbeef1234567890',
    }
    const sealed = await sealQueuePayload('email', 'send-password-reset-email', payload)

    assert.match(sealed.__sealedQueuePayload, /^kms:v1:[0-9a-f]{8}:/)
    assert.notInclude(JSON.stringify(sealed), 'sigiloso@campo.org')
    assert.notInclude(JSON.stringify(sealed), 'deadbeef1234567890')

    const opened = await openQueuePayload<typeof payload>(
      'email',
      'send-password-reset-email',
      sealed
    )
    assert.deepEqual(opened, payload)

    // Mover o payload para outro job ou fila falha na AAD do GCM
    await assert.rejects(() => openQueuePayload('email', 'send-welcome-email', sealed))
    await assert.rejects(() =>
      openQueuePayload('search-indexing', 'send-password-reset-email', sealed)
    )
  })

  test('validateCryptoConfiguration falha fechado em entropia baixa, reuso, RSA fraca/inválida e drivers KMS mal configurados', ({
    assert,
  }) => {
    // Reuso com APP_KEY
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'development',
          appKey: KEY_A,
          financialKey: KEY_A,
          piiKey: KEY_B,
          piiBlindIndexKey: KEY_C,
        }),
      /distintas/
    )

    // Chave menor que 32 caracteres
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'development',
          appKey: KEY_A,
          financialKey: 'short-key',
          piiKey: KEY_B,
          piiBlindIndexKey: KEY_C,
        }),
      /32/
    )

    // Entropia insuficiente (caracteres repetidos)
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'development',
          appKey: KEY_A,
          financialKey: 'a'.repeat(64),
          piiKey: KEY_B,
          piiBlindIndexKey: KEY_C,
        }),
      /entropia insuficiente/
    )

    // Previous key fraca também é rejeitada
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'development',
          appKey: KEY_A,
          financialKey: KEY_B,
          financialPreviousKeys: ['x'.repeat(40)],
          piiKey: KEY_C,
          piiBlindIndexKey: KEY_D,
        }),
      /entropia insuficiente/
    )

    // Em produção exige SECURITY_ENVELOPE_PRIVATE_KEY
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'production',
          appKey: KEY_A,
          financialKey: KEY_B,
          piiKey: KEY_C,
          piiBlindIndexKey: KEY_D,
        }),
      /SECURITY_ENVELOPE_PRIVATE_KEY/
    )

    // Chave RSA malformada ou fraca (< 2048 bits) falha no boot
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'production',
          appKey: KEY_A,
          financialKey: KEY_B,
          piiKey: KEY_C,
          piiBlindIndexKey: KEY_D,
          envelopePrivateKey: Buffer.from('not-a-pem').toString('base64'),
        }),
      /SECURITY_ENVELOPE_PRIVATE_KEY inválida/
    )
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'production',
          appKey: KEY_A,
          financialKey: KEY_B,
          piiKey: KEY_C,
          piiBlindIndexKey: KEY_D,
          envelopePrivateKey: rsaPrivateKeyBase64(1024),
        }),
      /inferior a 2048 bits/
    )

    // KMS_DRIVER=vault_transit permite rodar sem chaves locais legadas, mas exige isolamento de chaves
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'production',
          kmsDriver: 'vault_transit',
          appKey: KEY_A,
          piiBlindIndexKey: KEY_D,
          envelopePrivateKey: rsaPrivateKeyBase64(2048),
          vaultAddr: 'https://openbao.internal:8200',
          vaultToken: 'hvs.example-token',
          vaultFinancialKey: 'same-key',
          vaultPiiKey: 'same-key',
        }),
      /chaves distintas/
    )

    assert.doesNotThrow(() =>
      validateCryptoConfiguration({
        nodeEnv: 'production',
        kmsDriver: 'vault_transit',
        appKey: KEY_A,
        piiBlindIndexKey: KEY_D,
        envelopePrivateKey: rsaPrivateKeyBase64(2048),
        vaultAddr: 'https://openbao.internal:8200',
        vaultRoleId: 'role-id-123',
        vaultSecretId: 'secret-id-456',
        vaultFinancialKey: 'missionapp-financial',
        vaultPiiKey: 'missionapp-pii',
      })
    )

    // KMS_DRIVER=aws_kms permite rodar sem chaves locais legadas, mas rejeita mesma chave nos 2 domínios
    assert.throws(
      () =>
        validateCryptoConfiguration({
          nodeEnv: 'production',
          kmsDriver: 'aws_kms',
          appKey: KEY_A,
          piiBlindIndexKey: KEY_D,
          envelopePrivateKey: rsaPrivateKeyBase64(2048),
          awsKmsRegion: 'sa-east-1',
          awsKmsFinancialKeyId: 'alias/same',
          awsKmsPiiKeyId: 'alias/same',
          awsKmsAccessKeyId: 'AKIAEXAMPLE',
          awsKmsSecretAccessKey: 'super-secret-value',
        }),
      /chaves distintas/
    )

    assert.doesNotThrow(() =>
      validateCryptoConfiguration({
        nodeEnv: 'production',
        kmsDriver: 'aws_kms',
        appKey: KEY_A,
        piiBlindIndexKey: KEY_D,
        envelopePrivateKey: rsaPrivateKeyBase64(2048),
        awsKmsRegion: 'sa-east-1',
        awsKmsFinancialKeyId: 'alias/missionapp-financial',
        awsKmsPiiKeyId: 'alias/missionapp-pii',
        awsKmsAccessKeyId: 'AKIAEXAMPLE',
        awsKmsSecretAccessKey: 'super-secret-value',
      })
    )

    assert.match(keyFingerprint(KEY_A), /^[0-9a-f]{8}$/)
    assert.notEqual(keyFingerprint(KEY_A), keyFingerprint(KEY_B))
  })
})
