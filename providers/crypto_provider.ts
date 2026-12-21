import {
  closeKeyManagementProvider,
  getKeyManagementProvider,
} from '#services/shared/crypto/kms/kms_factory'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import {
  runCryptoSelfTest,
  validateCryptoConfiguration,
} from '#services/shared/crypto/validate_crypto_config'
import env from '#start/env'
import type { ApplicationService } from '@adonisjs/core/types'

function parseList(secret: { release(): string } | undefined): string[] {
  return (secret?.release() ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * Valida fail-closed no boot todas as chaves criptográficas (incluindo RSA de
 * envelope e driver KMS ativo), executa healthcheck do KMS e auto-teste completo
 * de cifragem/decifragem antes de aceitar tráfego, e zera DEKs em RAM no shutdown.
 */
export default class CryptoProvider {
  constructor(protected app: ApplicationService) {}

  async boot() {
    validateCryptoConfiguration({
      nodeEnv: env.get('NODE_ENV'),
      kmsDriver: env.get('KMS_DRIVER') ?? 'local',
      appKey: env.get('APP_KEY').release(),
      financialKey: env.get('FINANCIAL_DATA_ENCRYPTION_KEY')?.release(),
      financialPreviousKeys: parseList(env.get('FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS')),
      piiKey: env.get('PII_ENCRYPTION_KEY')?.release(),
      piiPreviousKeys: parseList(env.get('PII_ENCRYPTION_PREVIOUS_KEYS')),
      piiBlindIndexKey: env.get('PII_BLIND_INDEX_KEY').release(),
      piiBlindIndexPreviousKeys: parseList(env.get('PII_BLIND_INDEX_PREVIOUS_KEYS')),
      envelopePrivateKey: env.get('SECURITY_ENVELOPE_PRIVATE_KEY')?.release(),
      envelopePreviousPrivateKeys: parseList(env.get('SECURITY_ENVELOPE_PREVIOUS_PRIVATE_KEYS')),
      awsKmsRegion: env.get('AWS_KMS_REGION'),
      awsKmsFinancialKeyId: env.get('AWS_KMS_FINANCIAL_KEY_ID'),
      awsKmsPiiKeyId: env.get('AWS_KMS_PII_KEY_ID'),
      awsKmsAccessKeyId: env.get('AWS_KMS_ACCESS_KEY_ID'),
      awsKmsSecretAccessKey: env.get('AWS_KMS_SECRET_ACCESS_KEY')?.release(),
      vaultAddr: env.get('VAULT_ADDR'),
      vaultToken: env.get('VAULT_TOKEN')?.release(),
      vaultRoleId: env.get('VAULT_ROLE_ID'),
      vaultSecretId: env.get('VAULT_SECRET_ID')?.release(),
      vaultK8sRole: env.get('VAULT_K8S_ROLE'),
      vaultFinancialKey: env.get('VAULT_TRANSIT_FINANCIAL_KEY'),
      vaultPiiKey: env.get('VAULT_TRANSIT_PII_KEY'),
    })

    // Garante parsing imediato das chaves RSA de envelope no boot
    getSecurityEnvelopeService()
  }

  async start() {
    await getKeyManagementProvider().healthCheck()
    await runCryptoSelfTest()
  }

  async shutdown() {
    closeKeyManagementProvider()
  }
}
