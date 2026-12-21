import env from '#start/env'
import { AwsKmsAdapter } from './aws_kms_adapter.ts'
import type { KeyManagementProvider } from './key_management_provider.ts'
import { KmsEnvelopeCipher } from './kms_envelope_cipher.ts'
import { LocalEnvKmsAdapter } from './local_env_kms_adapter.ts'

function parseList(secret: { release(): string } | undefined): string[] {
  return (secret?.release() ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

let providerSingleton: KeyManagementProvider | null = null

/**
 * Resolve o adapter KMS configurado (`KMS_DRIVER=local` ou `aws_kms`).
 */
export function getKeyManagementProvider(): KeyManagementProvider {
  if (providerSingleton) return providerSingleton

  const driver = env.get('KMS_DRIVER') ?? 'local'

  if (driver === 'aws_kms') {
    const region = env.get('AWS_KMS_REGION')
    const financialKeyId = env.get('AWS_KMS_FINANCIAL_KEY_ID')
    const piiKeyId = env.get('AWS_KMS_PII_KEY_ID')
    const accessKeyId = env.get('AWS_KMS_ACCESS_KEY_ID')
    const secretAccessKey = env.get('AWS_KMS_SECRET_ACCESS_KEY')?.release()

    if (!region || !financialKeyId || !piiKeyId || !accessKeyId || !secretAccessKey) {
      throw new Error(
        'KMS_DRIVER=aws_kms exige AWS_KMS_REGION, AWS_KMS_FINANCIAL_KEY_ID, AWS_KMS_PII_KEY_ID, AWS_KMS_ACCESS_KEY_ID e AWS_KMS_SECRET_ACCESS_KEY.'
      )
    }

    providerSingleton = new AwsKmsAdapter({
      region,
      endpoint: env.get('AWS_KMS_ENDPOINT'),
      financialKeyId,
      piiKeyId,
      accessKeyId,
      secretAccessKey,
    })
    return providerSingleton
  }

  providerSingleton = new LocalEnvKmsAdapter({
    financial: {
      activeKey: env.get('FINANCIAL_DATA_ENCRYPTION_KEY').release(),
      previousKeys: parseList(env.get('FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS')),
    },
    pii: {
      activeKey: env.get('PII_ENCRYPTION_KEY').release(),
      previousKeys: parseList(env.get('PII_ENCRYPTION_PREVIOUS_KEYS')),
    },
  })
  return providerSingleton
}

export function getKmsEnvelopeCipher(): KmsEnvelopeCipher {
  return new KmsEnvelopeCipher(getKeyManagementProvider())
}
