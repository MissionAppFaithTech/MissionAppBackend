import { keyFingerprint } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createHash, createHmac } from 'node:crypto'
import { DekReadCache } from './dek_read_cache.ts'
import type {
  DataKeyResult,
  DecryptedDataKeyResult,
  KeyManagementProvider,
} from './key_management_provider.ts'

export type AwsKmsConfig = {
  region: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  financialKeyId: string
  piiKeyId: string
  financialPreviousKeyIds?: string[]
  piiPreviousKeyIds?: string[]
  endpoint?: string
  cacheTtlMs?: number
  maxCacheEntries?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  requestTimeoutMs?: number
}

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_CACHE_ENTRIES = 512
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_RETRY_BASE_DELAY_MS = 100
const DEFAULT_REQUEST_TIMEOUT_MS = 5000
const AES_256_KEY_BYTES = 32
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504])

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function signAwsV4(params: {
  method: string
  url: URL
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  amzTarget: string
  body: string
}): Record<string, string> {
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = sha256Hex(params.body)
  const host = params.url.host

  const headerPairs: Array<[string, string]> = [
    ['content-type', 'application/x-amz-json-1.1'],
    ['host', host],
    ['x-amz-date', amzDate],
  ]
  if (params.sessionToken) {
    headerPairs.push(['x-amz-security-token', params.sessionToken])
  }
  headerPairs.push(['x-amz-target', params.amzTarget])

  // SigV4 exige cabeçalhos canônicos ordenados lexicograficamente
  headerPairs.sort(([a], [b]) => a.localeCompare(b))

  const canonicalHeaders = `${headerPairs.map(([k, v]) => `${k}:${v}`).join('\n')}\n`
  const signedHeaders = headerPairs.map(([k]) => k).join(';')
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

  const headers: Record<string, string> = {
    'content-type': 'application/x-amz-json-1.1',
    'x-amz-date': amzDate,
    'x-amz-target': params.amzTarget,
    'authorization': `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
  if (params.sessionToken) {
    headers['x-amz-security-token'] = params.sessionToken
  }
  return headers
}

type AttemptOutcome<T> = { ok: true; data: T } | { ok: false; error: Error; retryable: boolean }

/**
 * Adapter AWS KMS (`KMS_DRIVER=aws_kms`) usando protocolo oficial JSON-RPC
 * assinado com AWS Signature v4 (com suporte opcional a STS `sessionToken` para
 * IAM Roles / IRSA), resolução de ARN canônico via `DescribeKey` (corrige
 * compatibilidade com aliases na rotação), verificação de `KeyId` no `Decrypt`
 * (bloqueia troca entre chaves da mesma conta), retry com backoff em falhas
 * transitórias (429/5xx) e cache TTL limitado com zeragem de memória.
 */
export class AwsKmsAdapter implements KeyManagementProvider {
  readonly driver = 'aws_kms' as const
  readonly #endpoint: URL
  readonly #readCache: DekReadCache
  readonly #maxRetries: number
  readonly #retryBaseDelayMs: number
  readonly #requestTimeoutMs: number
  readonly #resolvedActiveArns = new Map<CipherDomain, string>()
  readonly #allowedKeyIds: Record<CipherDomain, Set<string>>

  constructor(private readonly config: AwsKmsConfig) {
    this.#endpoint = new URL(config.endpoint ?? `https://kms.${config.region}.amazonaws.com/`)
    this.#readCache = new DekReadCache(
      config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
      config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES
    )
    this.#maxRetries = Math.max(1, config.maxRetries ?? DEFAULT_MAX_RETRIES)
    this.#retryBaseDelayMs = Math.max(1, config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    this.#requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.#allowedKeyIds = {
      financial: new Set([config.financialKeyId, ...(config.financialPreviousKeyIds ?? [])]),
      pii: new Set([config.piiKeyId, ...(config.piiPreviousKeyIds ?? [])]),
    }
  }

  activeKeyId(domain: CipherDomain): string {
    return keyFingerprint(this.canonicalActiveKeyFor(domain))
  }

  async generateDataKey(domain: CipherDomain): Promise<DataKeyResult> {
    const response = await this.rpc<{
      KeyId: string
      Plaintext: string
      CiphertextBlob: string
    }>('TrentService.GenerateDataKey', {
      KeyId: this.canonicalActiveKeyFor(domain),
      KeySpec: 'AES_256',
      EncryptionContext: this.encryptionContext(domain),
    })

    const plaintextKey = Buffer.from(response.Plaintext, 'base64')
    if (plaintextKey.length !== AES_256_KEY_BYTES) {
      plaintextKey.fill(0)
      throw new Error(`AWS KMS GenerateDataKey retornou DEK com tamanho inválido (${domain}).`)
    }

    this.registerCanonicalKey(domain, response.KeyId, true)
    const encryptedDataKey = Buffer.from(response.CiphertextBlob, 'base64').toString('base64url')
    const keyId = keyFingerprint(response.KeyId)

    return { plaintextKey, encryptedDataKey, keyId }
  }

  async decryptDataKey(
    domain: CipherDomain,
    encryptedDataKey: string
  ): Promise<DecryptedDataKeyResult> {
    const cached = this.#readCache.get(domain, encryptedDataKey)
    if (cached) return cached

    const decryptPayload: Record<string, unknown> = {
      CiphertextBlob: Buffer.from(encryptedDataKey, 'base64url').toString('base64'),
      EncryptionContext: this.encryptionContext(domain),
    }

    if (!this.hasPreviousKeys(domain)) {
      decryptPayload.KeyId = this.canonicalActiveKeyFor(domain)
    }

    const response = await this.rpc<{ KeyId: string; Plaintext: string }>(
      'TrentService.Decrypt',
      decryptPayload
    )

    if (!this.isAllowedKeyId(domain, response.KeyId)) {
      throw new Error(`AWS KMS Decrypt retornou KeyId não autorizado para o domínio "${domain}".`)
    }

    const plaintextKey = Buffer.from(response.Plaintext, 'base64')
    if (plaintextKey.length !== AES_256_KEY_BYTES) {
      plaintextKey.fill(0)
      throw new Error(`AWS KMS Decrypt retornou DEK com tamanho inválido (${domain}).`)
    }

    const keyId = keyFingerprint(response.KeyId)
    this.#readCache.set(domain, encryptedDataKey, plaintextKey, keyId)
    return { plaintextKey, keyId }
  }

  async healthCheck(): Promise<void> {
    for (const domain of ['financial', 'pii'] as const) {
      await this.describeAndRegisterDomain(domain)
    }
  }

  close(): void {
    this.#readCache.clear()
  }

  private async describeAndRegisterDomain(domain: CipherDomain): Promise<void> {
    const response = await this.rpc<{
      KeyMetadata?: { KeyId?: string; Arn?: string; KeyState?: string }
    }>('TrentService.DescribeKey', { KeyId: this.configuredActiveKeyFor(domain) })

    if (response.KeyMetadata?.KeyState !== 'Enabled') {
      throw new Error(
        `AWS KMS key para domínio "${domain}" não está Enabled (${response.KeyMetadata?.KeyState ?? 'desconhecido'}).`
      )
    }

    const canonical = response.KeyMetadata.Arn ?? response.KeyMetadata.KeyId
    if (canonical) {
      this.registerCanonicalKey(domain, canonical, true)
    }

    for (const prevKeyId of this.configuredPreviousKeysFor(domain)) {
      const prevResponse = await this.rpc<{ KeyMetadata?: { KeyId?: string; Arn?: string } }>(
        'TrentService.DescribeKey',
        { KeyId: prevKeyId }
      )
      const prevCanonical = prevResponse.KeyMetadata?.Arn ?? prevResponse.KeyMetadata?.KeyId
      if (prevCanonical) {
        this.registerCanonicalKey(domain, prevCanonical, false)
      }
    }
  }

  private configuredActiveKeyFor(domain: CipherDomain): string {
    return domain === 'financial' ? this.config.financialKeyId : this.config.piiKeyId
  }

  private configuredPreviousKeysFor(domain: CipherDomain): string[] {
    return domain === 'financial'
      ? (this.config.financialPreviousKeyIds ?? [])
      : (this.config.piiPreviousKeyIds ?? [])
  }

  private hasPreviousKeys(domain: CipherDomain): boolean {
    return this.configuredPreviousKeysFor(domain).length > 0
  }

  private canonicalActiveKeyFor(domain: CipherDomain): string {
    return this.#resolvedActiveArns.get(domain) ?? this.configuredActiveKeyFor(domain)
  }

  private registerCanonicalKey(domain: CipherDomain, keyIdOrArn: string, isActive: boolean): void {
    if (isActive) {
      this.#resolvedActiveArns.set(domain, keyIdOrArn)
    }
    this.#allowedKeyIds[domain].add(keyIdOrArn)
  }

  private isAllowedKeyId(domain: CipherDomain, returnedKeyId: string): boolean {
    if (!returnedKeyId) return false
    const allowed = this.#allowedKeyIds[domain]
    if (allowed.has(returnedKeyId)) return true

    for (const candidate of allowed) {
      const isBareKeyUuid = !candidate.startsWith('arn:') && !candidate.startsWith('alias/')
      if (isBareKeyUuid && returnedKeyId.endsWith(`:key/${candidate}`)) {
        return true
      }
    }
    return false
  }

  private encryptionContext(domain: CipherDomain): Record<string, string> {
    return { app: 'missionapp', domain }
  }

  private async executeAttempt<T>(target: string, body: string): Promise<AttemptOutcome<T>> {
    const headers = signAwsV4({
      method: 'POST',
      url: this.#endpoint,
      region: this.config.region,
      service: 'kms',
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      sessionToken: this.config.sessionToken,
      amzTarget: target,
      body,
    })

    try {
      const response = await fetch(this.#endpoint, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(this.#requestTimeoutMs),
      })

      if (response.ok) {
        return { ok: true, data: (await response.json()) as T }
      }

      const text = await response.text().catch(() => '')
      return {
        ok: false,
        error: new Error(`AWS KMS ${target} falhou com HTTP ${response.status}: ${text}`),
        retryable: RETRYABLE_HTTP_STATUSES.has(response.status),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        error: new Error(`AWS KMS ${target} falhou na comunicação: ${msg}`),
        retryable: true,
      }
    }
  }

  private async rpc<T>(target: string, payload: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(payload)

    for (let attempt = 1; attempt <= this.#maxRetries; attempt++) {
      const outcome = await this.executeAttempt<T>(target, body)
      if (outcome.ok) return outcome.data
      if (!outcome.retryable || attempt === this.#maxRetries) {
        throw outcome.error
      }
      await sleep(this.#retryBaseDelayMs * 2 ** (attempt - 1))
    }

    throw new Error(`AWS KMS ${target} falhou.`)
  }
}
