import env from '#start/env'
import { AwsKmsAdapter } from './aws_kms_adapter.ts'
import { CachingKeyManagementProvider } from './caching_key_management_provider.ts'
import type { KeyManagementProvider } from './key_management_provider.ts'
import { KmsEnvelopeCipher } from './kms_envelope_cipher.ts'
import { LocalEnvKmsAdapter } from './local_env_kms_adapter.ts'
import { VaultTransitKmsAdapter } from './vault_transit_kms_adapter.ts'
import type { VaultAuthConfig } from './vault_transit_kms_adapter.ts'

function parseSecretList(secret: { release(): string } | undefined): string[] {
  return (secret?.release() ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function parsePlainList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function resolveVaultAuth(): VaultAuthConfig {
  const token = env.get('VAULT_TOKEN')?.release().trim()
  const roleId = env.get('VAULT_ROLE_ID')?.trim()
  const secretId = env.get('VAULT_SECRET_ID')?.release().trim()
  const k8sRole = env.get('VAULT_K8S_ROLE')?.trim()

  if (roleId && secretId) {
    return { mode: 'approle', roleId, secretId, authMount: env.get('VAULT_AUTH_MOUNT') }
  }
  if (k8sRole) {
    return {
      mode: 'kubernetes',
      role: k8sRole,
      jwtPath: env.get('VAULT_K8S_JWT_PATH'),
      authMount: env.get('VAULT_AUTH_MOUNT'),
    }
  }
  if (token) {
    return { mode: 'token', token }
  }

  throw new Error(
    'KMS_DRIVER=vault_transit exige VAULT_TOKEN, ou VAULT_ROLE_ID + VAULT_SECRET_ID (AppRole), ou VAULT_K8S_ROLE (Kubernetes).'
  )
}

function createVaultProvider(
  cacheTtlMs: number | undefined,
  cacheMaxUses: number | undefined
): KeyManagementProvider {
  const address = env.get('VAULT_ADDR')
  if (!address) {
    throw new Error('KMS_DRIVER=vault_transit exige VAULT_ADDR.')
  }

  const raw = new VaultTransitKmsAdapter({
    address,
    auth: resolveVaultAuth(),
    financialKeyName: env.get('VAULT_TRANSIT_FINANCIAL_KEY') ?? 'missionapp-financial',
    piiKeyName: env.get('VAULT_TRANSIT_PII_KEY') ?? 'missionapp-pii',
    transitMount: env.get('VAULT_TRANSIT_MOUNT'),
    namespace: env.get('VAULT_NAMESPACE'),
    allowInsecureHttp: env.get('VAULT_ALLOW_INSECURE_HTTP'),
    nodeEnv: env.get('NODE_ENV'),
  })

  return new CachingKeyManagementProvider(raw, {
    writeTtlMs: cacheTtlMs,
    maxEncryptionsPerDek: cacheMaxUses ?? 100,
  })
}

function createAwsProvider(
  cacheTtlMs: number | undefined,
  cacheMaxUses: number | undefined
): KeyManagementProvider {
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

  const raw = new AwsKmsAdapter({
    region,
    endpoint: env.get('AWS_KMS_ENDPOINT'),
    financialKeyId,
    piiKeyId,
    financialPreviousKeyIds: parsePlainList(env.get('AWS_KMS_FINANCIAL_PREVIOUS_KEY_IDS')),
    piiPreviousKeyIds: parsePlainList(env.get('AWS_KMS_PII_PREVIOUS_KEY_IDS')),
    accessKeyId,
    secretAccessKey,
    sessionToken: env.get('AWS_KMS_SESSION_TOKEN')?.release(),
  })

  return new CachingKeyManagementProvider(raw, {
    writeTtlMs: cacheTtlMs,
    maxEncryptionsPerDek: cacheMaxUses ?? 100,
  })
}

function createLocalProvider(
  cacheTtlMs: number | undefined,
  cacheMaxUses: number | undefined
): KeyManagementProvider {
  const financialKey = env.get('FINANCIAL_DATA_ENCRYPTION_KEY')?.release()
  const piiKey = env.get('PII_ENCRYPTION_KEY')?.release()
  if (!financialKey || !piiKey) {
    throw new Error(
      'KMS_DRIVER=local exige FINANCIAL_DATA_ENCRYPTION_KEY e PII_ENCRYPTION_KEY configuradas.'
    )
  }

  const local = new LocalEnvKmsAdapter({
    financial: {
      activeKey: financialKey,
      previousKeys: parseSecretList(env.get('FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS')),
    },
    pii: {
      activeKey: piiKey,
      previousKeys: parseSecretList(env.get('PII_ENCRYPTION_PREVIOUS_KEYS')),
    },
  })

  if (cacheMaxUses && cacheMaxUses > 1) {
    return new CachingKeyManagementProvider(local, {
      writeTtlMs: cacheTtlMs,
      maxEncryptionsPerDek: cacheMaxUses,
    })
  }
  return local
}

let providerSingleton: KeyManagementProvider | null = null

/**
 * Resolve o adapter KMS configurado (`KMS_DRIVER=local` | `vault_transit` |
 * `aws_kms`), aplicando Data Key Caching limitado em drivers remotos (ou quando
 * explicitamente configurado via `KMS_DEK_CACHE_MAX_USES`).
 */
export function getKeyManagementProvider(): KeyManagementProvider {
  if (providerSingleton) return providerSingleton

  const driver = env.get('KMS_DRIVER') ?? 'local'
  const cacheTtlMs = env.get('KMS_DEK_CACHE_TTL_MS')
  const cacheMaxUses = env.get('KMS_DEK_CACHE_MAX_USES')

  if (driver === 'vault_transit') {
    providerSingleton = createVaultProvider(cacheTtlMs, cacheMaxUses)
  } else if (driver === 'aws_kms') {
    providerSingleton = createAwsProvider(cacheTtlMs, cacheMaxUses)
  } else {
    providerSingleton = createLocalProvider(cacheTtlMs, cacheMaxUses)
  }

  return providerSingleton
}

export function getKmsEnvelopeCipher(): KmsEnvelopeCipher {
  return new KmsEnvelopeCipher(getKeyManagementProvider())
}

export function closeKeyManagementProvider(): void {
  providerSingleton?.close?.()
  providerSingleton = null
}
