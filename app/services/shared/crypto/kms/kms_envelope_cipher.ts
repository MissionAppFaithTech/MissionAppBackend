import { SensitiveDataCipher } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { KeyManagementProvider } from './key_management_provider.ts'

const KMS_ENVELOPE_PREFIX = /^kms:v1:([0-9a-f]{8}):([^:]+):([^:]+):([^:]+):([^:]+)$/

/**
 * Envelope Encryption (DEK por registro cifrada via KMS + AES-256-GCM com AAD
 * amarrada a `entity:entityId:field`).
 *
 * Mantém retrocompatibilidade completa na leitura com tokens `k:<kid>:...` e
 * ciphertexts legados sem prefixo da ADR-0043, sinalizando-os via
 * `needsReencryption()` para migração gradual via `node ace security:reencrypt`.
 */
export class KmsEnvelopeCipher {
  constructor(private readonly kms: KeyManagementProvider) {}

  async seal(
    domain: CipherDomain,
    entity: string,
    entityId: string,
    field: string,
    plaintext: string
  ): Promise<string> {
    const { plaintextKey, encryptedDataKey, keyId } = await this.kms.generateDataKey(domain)
    const iv = randomBytes(12)

    try {
      const cipher = createCipheriv('aes-256-gcm', plaintextKey, iv)
      cipher.setAAD(Buffer.from(`${entity}:${entityId}:${field}`, 'utf8'))
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()

      return [
        'kms',
        'v1',
        keyId,
        encryptedDataKey,
        iv.toString('base64url'),
        encrypted.toString('base64url'),
        tag.toString('base64url'),
      ].join(':')
    } finally {
      plaintextKey.fill(0)
    }
  }

  async open(
    domain: CipherDomain,
    entity: string,
    entityId: string,
    field: string,
    token: string
  ): Promise<string> {
    const match = KMS_ENVELOPE_PREFIX.exec(token)
    if (!match) {
      // Retrocompatibilidade com tokens `k:<kid>:...` e formato legado ADR-0043
      const legacy = new SensitiveDataCipher(domain, entity, entityId).decrypt(field, token)
      if (legacy === null) {
        throw new Error(`Dado cifrado ilegível em ${entity} (${entityId}.${field})`)
      }
      return legacy
    }

    const [, , encryptedDataKey, ivB64, ctB64, tagB64] = match
    const { plaintextKey } = await this.kms.decryptDataKey(domain, encryptedDataKey)

    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        plaintextKey,
        Buffer.from(ivB64, 'base64url')
      )
      decipher.setAAD(Buffer.from(`${entity}:${entityId}:${field}`, 'utf8'))
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'))
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(ctB64, 'base64url')),
        decipher.final(),
      ])
      return decrypted.toString('utf8')
    } finally {
      plaintextKey.fill(0)
    }
  }

  needsReencryption(domain: CipherDomain, token: string | null): boolean {
    if (token === null) return false
    const match = KMS_ENVELOPE_PREFIX.exec(token)
    if (!match) return true
    return match[1] !== this.kms.activeKeyId(domain)
  }

  async reencrypt(
    domain: CipherDomain,
    entity: string,
    entityId: string,
    field: string,
    token: string
  ): Promise<string> {
    const plain = await this.open(domain, entity, entityId, field, token)
    return this.seal(domain, entity, entityId, field, plain)
  }
}
