import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createHash } from 'node:crypto'

type ReadCacheEntry = {
  plaintextKey: Buffer
  keyId: string
  expiresAt: number
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Cache TTL limitado em memória para DEKs decifradas (compartilhado por
 * `VaultTransitKmsAdapter`, `AwsKmsAdapter` e `CachingKeyManagementProvider`),
 * sempre devolvendo cópia defensiva e zerando buffers (`Buffer.fill(0)`) na
 * evicção, expiração ou `clear()`.
 */
export class DekReadCache {
  readonly #entries = new Map<string, ReadCacheEntry>()

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number
  ) {}

  get(
    domain: CipherDomain,
    encryptedDataKey: string
  ): { plaintextKey: Buffer; keyId: string } | null {
    const cacheKey = sha256Hex(`${domain}:${encryptedDataKey}`)
    const cached = this.#entries.get(cacheKey)
    if (!cached) return null

    if (cached.expiresAt <= Date.now()) {
      cached.plaintextKey.fill(0)
      this.#entries.delete(cacheKey)
      return null
    }

    return {
      plaintextKey: Buffer.from(cached.plaintextKey),
      keyId: cached.keyId,
    }
  }

  set(domain: CipherDomain, encryptedDataKey: string, plaintextKey: Buffer, keyId: string): void {
    const cacheKey = sha256Hex(`${domain}:${encryptedDataKey}`)
    const existing = this.#entries.get(cacheKey)
    if (existing) {
      existing.plaintextKey.fill(0)
      this.#entries.delete(cacheKey)
    }

    if (this.#entries.size >= this.maxEntries) {
      const oldestKey = this.#entries.keys().next().value
      if (oldestKey) {
        this.#entries.get(oldestKey)?.plaintextKey.fill(0)
        this.#entries.delete(oldestKey)
      }
    }

    this.#entries.set(cacheKey, {
      plaintextKey: Buffer.from(plaintextKey),
      keyId,
      expiresAt: Date.now() + this.ttlMs,
    })
  }

  clear(): void {
    for (const entry of this.#entries.values()) {
      entry.plaintextKey.fill(0)
    }
    this.#entries.clear()
  }
}
