import { getKeyManagementProvider } from '#services/shared/crypto/kms/kms_factory'
import {
  runCryptoSelfTest,
  validateCryptoConfiguration,
} from '#services/shared/crypto/validate_crypto_config'
import env from '#start/env'
import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Valida fail-closed no boot todas as chaves criptográficas e executa um
 * auto-teste de cifragem/decifragem + healthcheck do KMS antes de aceitar tráfego.
 */
export default class CryptoProvider {
  constructor(protected app: ApplicationService) {}

  async boot() {
    validateCryptoConfiguration({
      nodeEnv: env.get('NODE_ENV'),
      appKey: env.get('APP_KEY').release(),
      financialKey: env.get('FINANCIAL_DATA_ENCRYPTION_KEY').release(),
      piiKey: env.get('PII_ENCRYPTION_KEY').release(),
      piiBlindIndexKey: env.get('PII_BLIND_INDEX_KEY').release(),
      envelopePrivateKey: env.get('SECURITY_ENVELOPE_PRIVATE_KEY')?.release(),
    })
  }

  async start() {
    runCryptoSelfTest()
    await getKeyManagementProvider().healthCheck()
  }
}
