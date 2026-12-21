import { SensitiveDataCipher } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { KeyManagementProvider } from './key_management_provider.ts'

// Nota: `encryptedDataKey` pode conter `:` no formato `vault:v1:<b64>` do OpenBao/Vault;
// por isso fazemos parse explícito ancorado pelos 3 segmentos finais (`iv:ct:tag`),
// mantendo compatibilidade 100% com `local` (`.` separado), `aws_kms` (base64url)
// e `vault_transit` (`vault:v<N>:<b64>`).
const KMS_TOKEN_HEADER_PATTERN = /^kms:v1:([0-9a-f]{8}):(.+)$/
const BASE64URL_NON_EMPTY = /^[A-Za-z0-9_-]+$/
const BASE64URL_MAYBE_EMPTY = /^[A-Za-z0-9_-]*$/
const AES_256_KEY_BYTES = 32
const GCM_IV_BYTES = 12
const GCM_TAG_BYTES = 16

type ParsedKmsToken = {
  tokenKeyId: string
  encryptedDataKey: string
  ivB64: string
  ctB64: string
  tagB64: string
}

function parseKmsEnvelopeToken(token: string): ParsedKmsToken | null {
  const headerMatch = KMS_TOKEN_HEADER_PATTERN.exec(token)
  if (!headerMatch) return null

  const tokenKeyId = headerMatch[1]
  const rest = headerMatch[2]

  const lastColon = rest.lastIndexOf(':')
  if (lastColon <= 0) return null
  const secondLastColon = rest.lastIndexOf(':', lastColon - 1)
  if (secondLastColon <= 0) return null
  const thirdLastColon = rest.lastIndexOf(':', secondLastColon - 1)
  if (thirdLastColon <= 0) return null

  const encryptedDataKey = rest.slice(0, thirdLastColon)
  const ivB64 = rest.slice(thirdLastColon + 1, secondLastColon)
  const ctB64 = rest.slice(secondLastColon + 1, lastColon)
  const tagB64 = rest.slice(lastColon + 1)

  if (
    !encryptedDataKey ||
    !BASE64URL_NON_EMPTY.test(ivB64) ||
    !BASE64URL_MAYBE_EMPTY.test(ctB64) ||
    !BASE64URL_NON_EMPTY.test(tagB64)
  ) {
    return null
  }

  return { tokenKeyId, encryptedDataKey, ivB64, ctB64, tagB64 }
}

/**
 * Envelope Encryption (DEK de 256 bits cifrada via KMS + AES-256-GCM com IV
 * estrito de 96 bits, tag estrita de 128 bits e AAD amarrada a
 * `entity:entityId:field`).
 *
 * - Suporta `LocalEnvKmsAdapter`, `VaultTransitKmsAdapter` (`vault:v<N>:...`) e
 *   `AwsKmsAdapter`.
 * - Valida correspondência entre o `kid` do token e o `keyId` autenticado pelo
 *   KMS na decifragem (impede spoofing de `kid` para burlar rotações).
 * - Mantém retrocompatibilidade na leitura com tokens `k:<kid>:...` e
 *   ciphertexts legados sem prefixo da ADR-0043, sinalizando-os via
 *   `needsReencryption()` para migração gradual via `node ace security:reencrypt`.
 */
export class KmsEnvelopeCipher {
  constructor(private readonly kms: KeyManagementProvider) {}

  /**
   * Verifica estritamente se uma string corresponde à estrutura canônica de um
   * token `kms:v1:...` (incluindo tamanhos exatos de IV=12B e tag=16B).
   */
  static isStrictKmsToken(value: unknown): value is string {
    if (typeof value !== 'string') return false
    const parsed = parseKmsEnvelopeToken(value)
    if (!parsed) return false
    return (
      Buffer.from(parsed.ivB64, 'base64url').length === GCM_IV_BYTES &&
      Buffer.from(parsed.tagB64, 'base64url').length === GCM_TAG_BYTES
    )
  }

  async seal(
    domain: CipherDomain,
    entity: string,
    entityId: string,
    field: string,
    plaintext: string
  ): Promise<string> {
    const { plaintextKey, encryptedDataKey, keyId } = await this.kms.generateDataKey(domain)

    try {
      if (plaintextKey.length !== AES_256_KEY_BYTES) {
        throw new Error(`DEK com tamanho inválido (${plaintextKey.length}B) em ${entity}.${field}`)
      }

      const iv = randomBytes(GCM_IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', plaintextKey, iv, {
        authTagLength: GCM_TAG_BYTES,
      })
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
    const parsed = parseKmsEnvelopeToken(token)
    if (!parsed) {
      // Se parece um token `kms:v1:` mas falhou no parse estrito (ex.: IV/tag adulterados),
      // falha fechado imediatamente sem tentar fallback legado.
      if (token.startsWith('kms:v1:')) {
        throw new Error(`Token KMS malformado em ${entity} (${entityId}.${field})`)
      }

      // Retrocompatibilidade com tokens `k:<kid>:...` e formato legado ADR-0043
      const legacy = new SensitiveDataCipher(domain, entity, entityId).decrypt(field, token)
      if (legacy === null) {
        throw new Error(`Dado cifrado ilegível em ${entity} (${entityId}.${field})`)
      }
      return legacy
    }

    const iv = Buffer.from(parsed.ivB64, 'base64url')
    const ct = Buffer.from(parsed.ctB64, 'base64url')
    const tag = Buffer.from(parsed.tagB64, 'base64url')

    if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
      throw new Error(
        `Parâmetros AES-GCM inválidos (IV=${iv.length}B, tag=${tag.length}B) em ${entity} (${entityId}.${field})`
      )
    }

    const { plaintextKey, keyId } = await this.kms.decryptDataKey(domain, parsed.encryptedDataKey)

    try {
      if (keyId !== parsed.tokenKeyId) {
        throw new Error(
          `Divergência de kid no envelope KMS (token=${parsed.tokenKeyId}, kms=${keyId}) em ${entity} (${entityId}.${field})`
        )
      }
      if (plaintextKey.length !== AES_256_KEY_BYTES) {
        throw new Error(`DEK decifrada com tamanho inválido em ${entity} (${entityId}.${field})`)
      }

      const decipher = createDecipheriv('aes-256-gcm', plaintextKey, iv, {
        authTagLength: GCM_TAG_BYTES,
      })
      decipher.setAAD(Buffer.from(`${entity}:${entityId}:${field}`, 'utf8'))
      decipher.setAuthTag(tag)
      const decrypted = Buffer.concat([decipher.update(ct), decipher.final()])
      return decrypted.toString('utf8')
    } finally {
      plaintextKey.fill(0)
    }
  }

  needsReencryption(domain: CipherDomain, token: string | null): boolean {
    if (token === null) return false
    const parsed = parseKmsEnvelopeToken(token)
    if (!parsed) return true
    return parsed.tokenKeyId !== this.kms.activeKeyId(domain)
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
