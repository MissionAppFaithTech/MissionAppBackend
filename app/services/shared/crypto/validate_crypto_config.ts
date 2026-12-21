import type { KmsDriver } from '#services/shared/crypto/kms/key_management_provider'
import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import env from '#start/env'
import { createPrivateKey } from 'node:crypto'
import { BlindIndex } from './blind_index.ts'
import { SensitiveDataCipher } from './sensitive_data_cipher.ts'

const MIN_SECRET_LENGTH = 32
const MIN_DISTINCT_CHARS = 8
const MIN_RSA_MODULUS_BITS = 2048

export type CryptoConfigSnapshot = {
  nodeEnv: 'development' | 'production' | 'test'
  kmsDriver?: KmsDriver
  appKey: string
  financialKey?: string
  financialPreviousKeys?: string[]
  piiKey?: string
  piiPreviousKeys?: string[]
  piiBlindIndexKey: string
  piiBlindIndexPreviousKeys?: string[]
  envelopePrivateKey?: string
  envelopePreviousPrivateKeys?: string[]
  // AWS KMS
  awsKmsRegion?: string
  awsKmsFinancialKeyId?: string
  awsKmsPiiKeyId?: string
  awsKmsAccessKeyId?: string
  awsKmsSecretAccessKey?: string
  // OpenBao / Vault Transit
  vaultAddr?: string
  vaultToken?: string
  vaultRoleId?: string
  vaultSecretId?: string
  vaultK8sRole?: string
  vaultFinancialKey?: string
  vaultPiiKey?: string
}

function assertStrongSecret(name: string, value: string | undefined): void {
  if (!value || value.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Chave criptográfica ${name} inválida: exige no mínimo ${MIN_SECRET_LENGTH} caracteres.`
    )
  }
  if (new Set(value).size < MIN_DISTINCT_CHARS) {
    throw new Error(
      `Chave criptográfica ${name} com entropia insuficiente: exige pelo menos ${MIN_DISTINCT_CHARS} caracteres distintos.`
    )
  }
}

function assertValidRsaPrivateKeyBase64(name: string, base64Pem: string): void {
  try {
    const pem = Buffer.from(base64Pem.trim(), 'base64').toString('utf8')
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'rsa') {
      throw new Error('tipo assimétrico não é RSA')
    }
    const modulusBits = key.asymmetricKeyDetails?.modulusLength ?? 0
    if (modulusBits < MIN_RSA_MODULUS_BITS) {
      throw new Error(`tamanho RSA (${modulusBits} bits) inferior a ${MIN_RSA_MODULUS_BITS} bits`)
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'formato inválido'
    throw new Error(`Chave ${name} inválida: ${reason}.`)
  }
}

function validateAwsKmsDriver(config: CryptoConfigSnapshot): void {
  const requiredFields: Array<[string, string | undefined]> = [
    ['AWS_KMS_REGION', config.awsKmsRegion],
    ['AWS_KMS_FINANCIAL_KEY_ID', config.awsKmsFinancialKeyId],
    ['AWS_KMS_PII_KEY_ID', config.awsKmsPiiKeyId],
    ['AWS_KMS_ACCESS_KEY_ID', config.awsKmsAccessKeyId],
    ['AWS_KMS_SECRET_ACCESS_KEY', config.awsKmsSecretAccessKey],
  ]
  const missing = requiredFields.filter(([, val]) => !val).map(([name]) => name)
  if (missing.length > 0) {
    throw new Error(`KMS_DRIVER=aws_kms exige: ${missing.join(', ')}.`)
  }
  if (config.awsKmsFinancialKeyId === config.awsKmsPiiKeyId) {
    throw new Error(
      'AWS_KMS_FINANCIAL_KEY_ID e AWS_KMS_PII_KEY_ID devem ser chaves distintas para isolamento de domínio.'
    )
  }
}

function validateVaultTransitDriver(config: CryptoConfigSnapshot): void {
  if (!config.vaultAddr?.trim()) {
    throw new Error('KMS_DRIVER=vault_transit exige VAULT_ADDR.')
  }
  const hasAuth =
    Boolean(config.vaultToken?.trim()) ||
    Boolean(config.vaultRoleId?.trim() && config.vaultSecretId?.trim()) ||
    Boolean(config.vaultK8sRole?.trim())
  if (!hasAuth) {
    throw new Error(
      'KMS_DRIVER=vault_transit exige VAULT_TOKEN, ou VAULT_ROLE_ID + VAULT_SECRET_ID, ou VAULT_K8S_ROLE.'
    )
  }
  const finKey = config.vaultFinancialKey?.trim() || 'missionapp-financial'
  const piiKey = config.vaultPiiKey?.trim() || 'missionapp-pii'
  if (finKey === piiKey) {
    throw new Error(
      'VAULT_TRANSIT_FINANCIAL_KEY e VAULT_TRANSIT_PII_KEY devem ser chaves distintas para isolamento de domínio.'
    )
  }
}

function validateDomainKeys(driver: KmsDriver, config: CryptoConfigSnapshot): void {
  assertStrongSecret('APP_KEY', config.appKey)
  assertStrongSecret('PII_BLIND_INDEX_KEY', config.piiBlindIndexKey)

  const domainActiveKeys: string[] = [config.appKey, config.piiBlindIndexKey]

  if (driver === 'local' || config.financialKey !== undefined) {
    assertStrongSecret('FINANCIAL_DATA_ENCRYPTION_KEY', config.financialKey)
    domainActiveKeys.push(config.financialKey!)
  }
  if (driver === 'local' || config.piiKey !== undefined) {
    assertStrongSecret('PII_ENCRYPTION_KEY', config.piiKey)
    domainActiveKeys.push(config.piiKey!)
  }

  if (new Set(domainActiveKeys).size !== domainActiveKeys.length) {
    throw new Error(
      'As chaves APP_KEY, FINANCIAL_DATA_ENCRYPTION_KEY, PII_ENCRYPTION_KEY e PII_BLIND_INDEX_KEY devem ser distintas entre si.'
    )
  }
}

function validatePreviousKeyGroups(config: CryptoConfigSnapshot): void {
  const groups: Array<[string, string[] | undefined]> = [
    ['FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS', config.financialPreviousKeys],
    ['PII_ENCRYPTION_PREVIOUS_KEYS', config.piiPreviousKeys],
    ['PII_BLIND_INDEX_PREVIOUS_KEYS', config.piiBlindIndexPreviousKeys],
  ]
  for (const [name, list] of groups) {
    for (const prev of list ?? []) {
      assertStrongSecret(name, prev)
    }
  }
}

function validateEnvelopePrivateKeys(config: CryptoConfigSnapshot): void {
  const primary = config.envelopePrivateKey?.trim()
  if (config.nodeEnv === 'production' && !primary) {
    throw new Error(
      'SECURITY_ENVELOPE_PRIVATE_KEY é obrigatória em produção para o envelope ponta-a-ponta de PII.'
    )
  }
  if (primary) {
    assertValidRsaPrivateKeyBase64('SECURITY_ENVELOPE_PRIVATE_KEY', primary)
  }
  for (const prevRsa of config.envelopePreviousPrivateKeys ?? []) {
    if (prevRsa.trim()) {
      assertValidRsaPrivateKeyBase64('SECURITY_ENVELOPE_PREVIOUS_PRIVATE_KEYS', prevRsa)
    }
  }
}

/**
 * Validação fail-closed das chaves criptográficas no boot da aplicação
 * (ADR-0043 / ADR-0046). Garante entropia mínima, isolamento estrito entre
 * domínios (`APP_KEY`, `FINANCIAL`, `PII`, `BLIND_INDEX`), configuração válida
 * do driver KMS ativo (`local`, `vault_transit` ou `aws_kms`) e chave RSA >= 2048
 * bits parseável no boot.
 *
 * @throws {Error} Configuração insegura ou incompleta.
 */
export function validateCryptoConfiguration(config: CryptoConfigSnapshot): void {
  const driver: KmsDriver = config.kmsDriver ?? 'local'
  validateDomainKeys(driver, config)
  validatePreviousKeyGroups(config)

  if (driver === 'aws_kms') {
    validateAwsKmsDriver(config)
  } else if (driver === 'vault_transit') {
    validateVaultTransitDriver(config)
  }

  validateEnvelopePrivateKeys(config)
}

async function selfTestKmsDomain(domain: 'financial' | 'pii', probe: string): Promise<void> {
  const kmsCipher = getKmsEnvelopeCipher()
  const sealed = await kmsCipher.seal(domain, 'boot', 'probe', 'check', probe)
  const opened = await kmsCipher.open(domain, 'boot', 'probe', 'check', sealed)
  if (opened !== probe) {
    throw new Error(`Auto-teste do KmsEnvelopeCipher (${domain}) falhou no boot.`)
  }

  let tamperRejected = false
  try {
    await kmsCipher.open(domain, 'boot', 'probe', 'other_field', sealed)
  } catch {
    tamperRejected = true
  }
  if (!tamperRejected) {
    throw new Error(`Auto-teste AAD do KmsEnvelopeCipher (${domain}) falhou no boot.`)
  }
}

/**
 * Auto-teste de boot: exercita `KmsEnvelopeCipher` (driver ativo + rejeição de
 * adulteração de AAD), `BlindIndex`, `SecurityEnvelopeService` e (quando chaves
 * locais existem) `SensitiveDataCipher` antes de aceitar tráfego.
 */
export async function runCryptoSelfTest(): Promise<void> {
  const probe = 'missionapp-boot-selftest'
  await selfTestKmsDomain('financial', probe)
  await selfTestKmsDomain('pii', probe)

  if (env.get('FINANCIAL_DATA_ENCRYPTION_KEY')?.release()) {
    const finCipher = new SensitiveDataCipher('financial', 'boot', 'probe')
    if (finCipher.decrypt('check', finCipher.encrypt('check', probe)) !== probe) {
      throw new Error('Auto-teste do encryptor legado financial falhou no boot.')
    }
  }

  if (env.get('PII_ENCRYPTION_KEY')?.release()) {
    const piiCipher = new SensitiveDataCipher('pii', 'boot', 'probe')
    if (piiCipher.decrypt('check', piiCipher.encrypt('check', probe)) !== probe) {
      throw new Error('Auto-teste do encryptor legado pii falhou no boot.')
    }
  }

  const hash = new BlindIndex().email('boot-probe@missionapp.local')
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error('Auto-teste do BlindIndex falhou no boot.')
  }

  const pub = await getSecurityEnvelopeService().publicKeyDescriptor()
  if (!/^[0-9a-f]{64}$/.test(pub.spkiSha256)) {
    throw new Error('Auto-teste do SecurityEnvelopeService falhou no boot.')
  }
}
