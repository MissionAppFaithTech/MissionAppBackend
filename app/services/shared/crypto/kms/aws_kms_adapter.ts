import { keyFingerprint } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createHash, createHmac } from 'node:crypto'
import type {
  DataKeyResult,
  DecryptedDataKeyResult,
  KeyManagementProvider,
} from './key_management_provider.ts'

export type AwsKmsConfig = {
  region: string
  accessKeyId: string
  secretAccessKey: string
  financialKeyId: string
  piiKeyId: string
  endpoint?: string
  cacheTtlMs?: number
  maxCacheEntries?: number
}

type CacheEntry = {
  plaintextKey: Buffer
  keyId: string
  expiresAt: number
}

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_CACHE_ENTRIES = 512

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

function signAwsV4(params: {
  method: string
  url: URL
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  amzTarget: string
  body: string
}): Record<string, string> {
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = sha256Hex(params.body)
  const host = params.url.host

  const canonicalHeaders =
    `content-type:application/x-amz-json-1.1\n` +
    `host:${host}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-target:${params.amzTarget}\n`
  const signedHeaders = 'content-type;host;x-amz-date;x-amz-target'
  const canonicalRequest = [
    params.method,
    params.url.pathname || '/',
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, params.region)
  const kService = hmacSha256(kRegion, params.service)
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    'content-type': 'application/x-amz-json-1.1',
    'x-amz-date': amzDate,
    'x-amz-target': params.amzTarget,
    'authorization': `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

/**
 * Adapter AWS KMS (`KMS_DRIVER=aws_kms`) usando protocolo oficial JSON-RPC
 * assinado com AWS Signature v4 (zero dependências extras), `EncryptionContext`
 * por domínio e cache TTL limitado em memória para DEKs decifradas.
 */
export class AwsKmsAdapter implements KeyManagementProvider {
  readonly driver = 'aws_kms' as const
  readonly #endpoint: URL
  readonly #cache = new Map<string, CacheEntry>()
  readonly #cacheTtlMs: number
  readonly #maxCacheEntries: number

  constructor(private readonly config: AwsKmsConfig) {
    this.#endpoint = new URL(config.endpoint ?? `https://kms.${config.region}.amazonaws.com/`)
    this.#cacheTtlMs = config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.#maxCacheEntries = config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES
  }

  activeKeyId(domain: CipherDomain): string {
    return keyFingerprint(this.keyArnFor(domain))
  }

  async generateDataKey(domain: CipherDomain): Promise<DataKeyResult> {
    const response = await this.rpc<{
      KeyId: string
      Plaintext: string
      CiphertextBlob: string
    }>('TrentService.GenerateDataKey', {
      KeyId: this.keyArnFor(domain),
      KeySpec: 'AES_256',
      EncryptionContext: this.encryptionContext(domain),
    })

    const plaintextKey = Buffer.from(response.Plaintext, 'base64')
    const encryptedDataKey = Buffer.from(response.CiphertextBlob, 'base64').toString('base64url')
    const keyId = keyFingerprint(response.KeyId)

    return { plaintextKey, encryptedDataKey, keyId }
  }

  async decryptDataKey(
    domain: CipherDomain,
    encryptedDataKey: string
  ): Promise<DecryptedDataKeyResult> {
    const cacheKey = sha256Hex(`${domain}:${encryptedDataKey}`)
    const cached = this.#cache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return { plaintextKey: Buffer.from(cached.plaintextKey), keyId: cached.keyId }
    }
    if (cached) {
      cached.plaintextKey.fill(0)
      this.#cache.delete(cacheKey)
    }

    const response = await this.rpc<{ KeyId: string; Plaintext: string }>('TrentService.Decrypt', {
      CiphertextBlob: Buffer.from(encryptedDataKey, 'base64url').toString('base64'),
      EncryptionContext: this.encryptionContext(domain),
    })

    const plaintextKey = Buffer.from(response.Plaintext, 'base64')
    const keyId = keyFingerprint(response.KeyId)

    if (this.#cache.size >= this.#maxCacheEntries) {
      const oldestKey = this.#cache.keys().next().value
      if (oldestKey) {
        this.#cache.get(oldestKey)?.plaintextKey.fill(0)
        this.#cache.delete(oldestKey)
      }
    }

    this.#cache.set(cacheKey, {
      plaintextKey: Buffer.from(plaintextKey),
      keyId,
      expiresAt: Date.now() + this.#cacheTtlMs,
    })

    return { plaintextKey, keyId }
  }

  async healthCheck(): Promise<void> {
    for (const domain of ['financial', 'pii'] as const) {
      const response = await this.rpc<{ KeyMetadata?: { KeyState?: string } }>(
        'TrentService.DescribeKey',
        { KeyId: this.keyArnFor(domain) }
      )
      if (response.KeyMetadata?.KeyState !== 'Enabled') {
        throw new Error(
          `AWS KMS key para domínio "${domain}" não está Enabled (${response.KeyMetadata?.KeyState ?? 'desconhecido'}).`
        )
      }
    }
  }

  private keyArnFor(domain: CipherDomain): string {
    return domain === 'financial' ? this.config.financialKeyId : this.config.piiKeyId
  }

  private encryptionContext(domain: CipherDomain): Record<string, string> {
    return { app: 'missionapp', domain }
  }

  private async rpc<T>(target: string, payload: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(payload)
    const headers = signAwsV4({
      method: 'POST',
      url: this.#endpoint,
      region: this.config.region,
      service: 'kms',
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      amzTarget: target,
      body,
    })

    const response = await fetch(this.#endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`AWS KMS ${target} falhou com HTTP ${response.status}: ${text}`)
    }

    return (await response.json()) as T
  }
}
