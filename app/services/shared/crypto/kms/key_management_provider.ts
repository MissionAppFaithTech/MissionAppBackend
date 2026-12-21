import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'

export type KmsDriver = 'local' | 'aws_kms' | 'vault_transit'

export type DataKeyResult = {
  plaintextKey: Buffer
  encryptedDataKey: string
  keyId: string
}

export type DecryptedDataKeyResult = {
  plaintextKey: Buffer
  keyId: string
}

/**
 * Seam de KMS para Envelope Encryption (ADR-0043 / ADR-0046).
 *
 * Três adapters reais satisfazem esta interface:
 * - `LocalEnvKmsAdapter` (`KMS_DRIVER=local`): KEKs derivadas de variáveis de ambiente.
 * - `VaultTransitKmsAdapter` (`KMS_DRIVER=vault_transit`): OpenBao / HashiCorp Vault Transit.
 * - `AwsKmsAdapter` (`KMS_DRIVER=aws_kms`): AWS KMS (`GenerateDataKey` / `Decrypt` via SigV4).
 */
export interface KeyManagementProvider {
  readonly driver: KmsDriver
  activeKeyId(domain: CipherDomain): string
  generateDataKey(domain: CipherDomain): Promise<DataKeyResult>
  decryptDataKey(domain: CipherDomain, encryptedDataKey: string): Promise<DecryptedDataKeyResult>
  healthCheck(): Promise<void>
  close?(): void
}
