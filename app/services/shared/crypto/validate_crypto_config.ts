import { BlindIndex } from './blind_index.ts'
import { SensitiveDataCipher } from './sensitive_data_cipher.ts'

const MIN_SECRET_LENGTH = 32

export type CryptoConfigSnapshot = {
  nodeEnv: 'development' | 'production' | 'test'
  appKey: string
  financialKey: string
  piiKey: string
  piiBlindIndexKey: string
  envelopePrivateKey?: string
}

/**
 * Validação fail-closed das chaves criptográficas no boot da aplicação
 * (ADR-0043 / ADR-0046). Garante entropia mínima, isolamento estrito entre
 * domínios (`APP_KEY`, `FINANCIAL`, `PII`, `BLIND_INDEX`) e presença da chave
 * RSA de envelope ponta-a-ponta em produção.
 *
 * @throws {Error} Configuração insegura ou incompleta.
 */
export function validateCryptoConfiguration(config: CryptoConfigSnapshot): void {
  const requiredEntries: Array<[string, string]> = [
    ['APP_KEY', config.appKey],
    ['FINANCIAL_DATA_ENCRYPTION_KEY', config.financialKey],
    ['PII_ENCRYPTION_KEY', config.piiKey],
    ['PII_BLIND_INDEX_KEY', config.piiBlindIndexKey],
  ]

  for (const [name, value] of requiredEntries) {
    if (!value || value.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `Chave criptográfica ${name} inválida: exige no mínimo ${MIN_SECRET_LENGTH} caracteres.`
      )
    }
  }

  const uniqueKeys = new Set(requiredEntries.map(([, value]) => value))
  if (uniqueKeys.size !== requiredEntries.length) {
    throw new Error(
      'As chaves APP_KEY, FINANCIAL_DATA_ENCRYPTION_KEY, PII_ENCRYPTION_KEY e PII_BLIND_INDEX_KEY devem ser distintas entre si.'
    )
  }

  if (config.nodeEnv === 'production' && !config.envelopePrivateKey?.trim()) {
    throw new Error(
      'SECURITY_ENVELOPE_PRIVATE_KEY é obrigatória em produção para o envelope ponta-a-ponta de PII.'
    )
  }
}

/**
 * Auto-teste de boot: confirma que os encryptors AES-256-GCM (`financial` e
 * `pii`) e o `BlindIndex` conseguem cifrar e decifrar antes de aceitar tráfego.
 */
export function runCryptoSelfTest(): void {
  const probe = 'missionapp-boot-selftest'

  const finCipher = new SensitiveDataCipher('financial', 'boot', 'probe')
  const finEncrypted = finCipher.encrypt('check', probe)
  if (finCipher.decrypt('check', finEncrypted) !== probe) {
    throw new Error('Auto-teste do encryptor financial falhou no boot.')
  }

  const piiCipher = new SensitiveDataCipher('pii', 'boot', 'probe')
  const piiEncrypted = piiCipher.encrypt('check', probe)
  if (piiCipher.decrypt('check', piiEncrypted) !== probe) {
    throw new Error('Auto-teste do encryptor pii falhou no boot.')
  }

  const hash = new BlindIndex().email('boot-probe@missionapp.local')
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error('Auto-teste do BlindIndex falhou no boot.')
  }
}
