import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { DekReadCache } from './dek_read_cache.ts'
import type {
  DataKeyResult,
  DecryptedDataKeyResult,
  KeyManagementProvider,
  KmsDriver,
} from './key_management_provider.ts'

export type DekCacheOptions = {
  /** TTL da DEK ativa de escrita em ms (padrão: 60s). */
  writeTtlMs?: number
  /** Limite máximo de operações `seal()` por DEK antes de gerar uma nova (padrão: 100). */
  maxEncryptionsPerDek?: number
  /** TTL das DEKs decifradas em leitura em ms (padrão: 5 min). */
  readTtlMs?: number
  /** Máximo de entradas no cache de leitura (padrão: 512). */
  maxReadEntries?: number
}

type WriteCacheEntry = {
  plaintextKey: Buffer
  encryptedDataKey: string
  keyId: string
  expiresAt: number
  usesRemaining: number
}

const DEFAULT_WRITE_TTL_MS = 60_000
const DEFAULT_MAX_ENCRYPTIONS_PER_DEK = 100
const DEFAULT_READ_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_READ_ENTRIES = 512

/**
 * Decorator de Data Key Caching limitado (padrão AWS Encryption SDK) aplicável
 * sobre qualquer `KeyManagementProvider` (`vault_transit`, `aws_kms`, `local`).
 *
 * - Evita 4-5 RPCs síncronos ao KMS a cada gravação de modelo com múltiplos
 *   campos PII e acelera migrações em lote (`security:reencrypt`).
 * - Cada `KmsEnvelopeCipher.seal()` continua gerando IV aleatório CSPRNG de 96
 *   bits e AAD única por linha/coluna; o limite estrito de usos (`maxEncryptionsPerDek`)
 *   e TTL curto (`writeTtlMs`) mantêm a margem de segurança de nonce do AES-GCM.
 * - Zera explicitamente buffers de DEKs (`Buffer.fill(0)`) na evicção, expiração,
 *   rotação de chave (`activeKeyId` divergente) e `close()`.
 */
export class CachingKeyManagementProvider implements KeyManagementProvider {
  readonly driver: KmsDriver
  readonly #writeTtlMs: number
  readonly #maxEncryptionsPerDek: number
  readonly #writeCache = new Map<CipherDomain, WriteCacheEntry>()
  readonly #readCache: DekReadCache

  constructor(
    private readonly inner: KeyManagementProvider,
    options: DekCacheOptions = {}
  ) {
    this.driver = inner.driver
    this.#writeTtlMs = Math.max(1_000, options.writeTtlMs ?? DEFAULT_WRITE_TTL_MS)
    this.#maxEncryptionsPerDek = Math.max(
      1,
      options.maxEncryptionsPerDek ?? DEFAULT_MAX_ENCRYPTIONS_PER_DEK
    )
    this.#readCache = new DekReadCache(
      Math.max(1_000, options.readTtlMs ?? DEFAULT_READ_TTL_MS),
      Math.max(1, options.maxReadEntries ?? DEFAULT_MAX_READ_ENTRIES)
    )
  }

  activeKeyId(domain: CipherDomain): string {
    return this.inner.activeKeyId(domain)
  }

  async generateDataKey(domain: CipherDomain): Promise<DataKeyResult> {
    if (this.#maxEncryptionsPerDek <= 1) {
      return this.inner.generateDataKey(domain)
    }

    const reusable = this.takeReusableWriteKey(domain)
    if (reusable) return reusable

    const fresh = await this.inner.generateDataKey(domain)
    this.#writeCache.set(domain, {
      plaintextKey: Buffer.from(fresh.plaintextKey),
      encryptedDataKey: fresh.encryptedDataKey,
      keyId: fresh.keyId,
      expiresAt: Date.now() + this.#writeTtlMs,
      usesRemaining: this.#maxEncryptionsPerDek - 1,
    })

    this.#readCache.set(domain, fresh.encryptedDataKey, fresh.plaintextKey, fresh.keyId)
    return fresh
  }

  async decryptDataKey(
    domain: CipherDomain,
    encryptedDataKey: string
  ): Promise<DecryptedDataKeyResult> {
    const cached = this.#readCache.get(domain, encryptedDataKey)
    if (cached) return cached

    const decrypted = await this.inner.decryptDataKey(domain, encryptedDataKey)
    this.#readCache.set(domain, encryptedDataKey, decrypted.plaintextKey, decrypted.keyId)
    return decrypted
  }

  async healthCheck(): Promise<void> {
    await this.inner.healthCheck()
    for (const domain of ['financial', 'pii'] as const) {
      const entry = this.#writeCache.get(domain)
      if (entry && entry.keyId !== this.inner.activeKeyId(domain)) {
        this.evictWriteEntry(domain)
      }
    }
  }

  close(): void {
    this.evictWriteEntry('financial')
    this.evictWriteEntry('pii')
    this.#readCache.clear()
    this.inner.close?.()
  }

  private takeReusableWriteKey(domain: CipherDomain): DataKeyResult | null {
    const existing = this.#writeCache.get(domain)
    if (!existing) return null

    const isStillValid =
      existing.expiresAt > Date.now() &&
      existing.usesRemaining > 0 &&
      existing.keyId === this.inner.activeKeyId(domain)

    if (!isStillValid) {
      this.evictWriteEntry(domain)
      return null
    }

    existing.usesRemaining -= 1
    const result: DataKeyResult = {
      plaintextKey: Buffer.from(existing.plaintextKey),
      encryptedDataKey: existing.encryptedDataKey,
      keyId: existing.keyId,
    }
    if (existing.usesRemaining === 0) {
      this.evictWriteEntry(domain)
    }
    return result
  }

  private evictWriteEntry(domain: CipherDomain): void {
    const entry = this.#writeCache.get(domain)
    if (!entry) return
    entry.plaintextKey.fill(0)
    this.#writeCache.delete(domain)
  }
}
