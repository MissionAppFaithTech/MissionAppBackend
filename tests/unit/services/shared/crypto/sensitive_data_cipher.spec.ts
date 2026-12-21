import { BlindIndex } from '#services/shared/crypto/blind_index'
import { keyFingerprint, SensitiveDataCipher } from '#services/shared/crypto/sensitive_data_cipher'
import { validateCryptoConfiguration } from '#services/shared/crypto/validate_crypto_config'
import encryption from '@adonisjs/core/services/encryption'
import { test } from '@japa/runner'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const KEY_C = 'c'.repeat(64)
const KEY_D = 'd'.repeat(64)

test.group('SensitiveDataCipher & BlindIndex', () => {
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
    const tampered = `${encrypted!.slice(0, -2)}AA`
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

  test('BlindIndex gera HMAC-SHA256 determinístico, normalizado e isolado por domínio', ({
    assert,
  }) => {
    const blindIndex = new BlindIndex(KEY_A)

    const h1 = blindIndex.email('  Missionario@Exemplo.COM  ')
    const h2 = blindIndex.email('missionario@exemplo.com')
    assert.equal(h1, h2)
    assert.match(h1, /^[0-9a-f]{64}$/)

    // Mesmo texto em domínios distintos produz hashes distintos
    const cpfAsEmail = blindIndex.email('12345678909')
    const cpfAsDoc = blindIndex.identityDocument('CPF', '12345678909')
    assert.notEqual(cpfAsEmail, cpfAsDoc)

    // Chaves diferentes produzem hashes diferentes
    const otherKeyIndex = new BlindIndex(KEY_B)
    assert.notEqual(h1, otherKeyIndex.email('missionario@exemplo.com'))
  })

  test('validateCryptoConfiguration falha fechado em chaves fracas, reutilizadas ou sem RSA em produção', ({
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

    // Configuração válida passa
    assert.doesNotThrow(() =>
      validateCryptoConfiguration({
        nodeEnv: 'development',
        appKey: KEY_A,
        financialKey: KEY_B,
        piiKey: KEY_C,
        piiBlindIndexKey: KEY_D,
      })
    )

    assert.match(keyFingerprint(KEY_A), /^[0-9a-f]{8}$/)
    assert.notEqual(keyFingerprint(KEY_A), keyFingerprint(KEY_B))
  })
})
