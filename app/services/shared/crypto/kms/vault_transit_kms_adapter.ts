import { keyFingerprint } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { readFile } from 'node:fs/promises'
import { DekReadCache } from './dek_read_cache.ts'
import type {
  DataKeyResult,
  DecryptedDataKeyResult,
  KeyManagementProvider,
} from './key_management_provider.ts'

export type VaultAuthConfig =
  | { mode: 'token'; token: string }
  | { mode: 'approle'; roleId: string; secretId: string; authMount?: string }
  | { mode: 'kubernetes'; role: string; jwtPath?: string; authMount?: string }

export type VaultTransitKmsConfig = {
  address: string
  auth: VaultAuthConfig
  financialKeyName: string
  piiKeyName: string
  transitMount?: string
  namespace?: string
  allowInsecureHttp?: boolean
  nodeEnv?: 'development' | 'production' | 'test'
  cacheTtlMs?: number
  maxCacheEntries?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  requestTimeoutMs?: number
}

type KeyMetadataState = {
  latestVersion: number
  derived: boolean
}

type VaultAttemptOutcome<T> =
  { kind: 'ok'; data: T } | { kind: 'reauth' } | { kind: 'error'; error: Error; retryable: boolean }

const DEFAULT_TRANSIT_MOUNT = 'transit'
const DEFAULT_K8S_JWT_PATH = '/var/run/secrets/kubernetes.io/serviceaccount/token'
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_CACHE_ENTRIES = 512
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_RETRY_BASE_DELAY_MS = 100
const DEFAULT_REQUEST_TIMEOUT_MS = 5000
const AES_256_KEY_BYTES = 32
const VAULT_CIPHERTEXT_PATTERN = /^vault:v(\d+):[A-Za-z0-9+/=_-]+$/
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sanitizeSegment(value: string): string {
  return value.replace(/^\/+|\/+$/g, '')
}

function assertSafeVaultEndpoint(config: VaultTransitKmsConfig): string {
  const parsed = new URL(config.address)
  const needsHttps =
    config.nodeEnv === 'production' &&
    !LOOPBACK_HOSTS.has(parsed.hostname) &&
    !config.allowInsecureHttp

  if (needsHttps && parsed.protocol !== 'https:') {
    throw new Error(
      'VAULT_ADDR deve usar HTTPS em produção (ou habilite VAULT_ALLOW_INSECURE_HTTP=true apenas em rede privada isolada).'
    )
  }
  return parsed.toString().replace(/\/+$/, '')
}

/**
 * Adapter self-hosted de KMS para OpenBao / HashiCorp Vault Transit Secrets
 * Engine (`KMS_DRIVER=vault_transit`, ADR-0046).
 *
 * - Suporta autenticação via Token estático (VPS simples/dev), AppRole
 *   (VPS/multi-réplica com renovação automática de lease) ou Kubernetes
 *   ServiceAccount (VKS/K8s).
 * - Usa `/v1/{mount}/datakey/plaintext/{key}` e `/v1/{mount}/decrypt/{key}`
 *   com isolamento de chave por domínio (`financial` vs `pii`) e `context`
 *   automático quando a chave Transit foi criada com `derived=true`.
 * - Detecta rotação de versão (`vault:v1:` → `vault:v2:`) via `GET /keys/{key}`
 *   para integração nativa com `node ace security:reencrypt`.
 */
export class VaultTransitKmsAdapter implements KeyManagementProvider {
  readonly driver = 'vault_transit' as const
  readonly #baseUrl: string
  readonly #transitMount: string
  readonly #namespace?: string
  readonly #readCache: DekReadCache
  readonly #maxRetries: number
  readonly #retryBaseDelayMs: number
  readonly #requestTimeoutMs: number
  readonly #keyMeta: Record<CipherDomain, KeyMetadataState> = {
    financial: { latestVersion: 1, derived: false },
    pii: { latestVersion: 1, derived: false },
  }

  #cachedToken: string | null = null
  #tokenExpiresAt = 0

  constructor(private readonly config: VaultTransitKmsConfig) {
    this.#baseUrl = assertSafeVaultEndpoint(config)
    this.#transitMount = sanitizeSegment(config.transitMount ?? DEFAULT_TRANSIT_MOUNT)
    this.#namespace = config.namespace?.trim() || undefined
    this.#readCache = new DekReadCache(
      config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
      config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES
    )
    this.#maxRetries = Math.max(1, config.maxRetries ?? DEFAULT_MAX_RETRIES)
    this.#retryBaseDelayMs = Math.max(1, config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    this.#requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

    if (config.auth.mode === 'token') {
      this.#cachedToken = config.auth.token
      this.#tokenExpiresAt = Number.POSITIVE_INFINITY
    }
  }

  activeKeyId(domain: CipherDomain): string {
    return this.versionFingerprint(domain, this.#keyMeta[domain].latestVersion)
  }

  async generateDataKey(domain: CipherDomain): Promise<DataKeyResult> {
    const keyName = this.keyNameFor(domain)
    const payload: Record<string, unknown> = { bits: 256 }
    if (this.#keyMeta[domain].derived) {
      payload.context = this.contextBase64(domain)
    }

    const response = await this.vaultRequest<{
      data?: { plaintext?: string; ciphertext?: string; key_version?: number }
    }>(
      'POST',
      `/v1/${this.#transitMount}/datakey/plaintext/${encodeURIComponent(keyName)}`,
      payload
    )

    const plaintextB64 = response.data?.plaintext
    const ciphertext = response.data?.ciphertext
    if (!plaintextB64 || !ciphertext) {
      throw new Error(`Vault/OpenBao datakey retornou payload incompleto (${domain}).`)
    }

    const version = this.parseCiphertextVersion(ciphertext, domain)
    if (version > this.#keyMeta[domain].latestVersion) {
      this.#keyMeta[domain].latestVersion = version
    }

    const plaintextKey = Buffer.from(plaintextB64, 'base64')
    if (plaintextKey.length !== AES_256_KEY_BYTES) {
      plaintextKey.fill(0)
      throw new Error(`Vault/OpenBao datakey retornou DEK com tamanho inválido (${domain}).`)
    }

    return {
      plaintextKey,
      encryptedDataKey: ciphertext,
      keyId: this.versionFingerprint(domain, version),
    }
  }

  async decryptDataKey(
    domain: CipherDomain,
    encryptedDataKey: string
  ): Promise<DecryptedDataKeyResult> {
    const version = this.parseCiphertextVersion(encryptedDataKey, domain)
    const keyId = this.versionFingerprint(domain, version)

    const cached = this.#readCache.get(domain, encryptedDataKey)
    if (cached) return cached

    const keyName = this.keyNameFor(domain)
    const payload: Record<string, unknown> = { ciphertext: encryptedDataKey }
    if (this.#keyMeta[domain].derived) {
      payload.context = this.contextBase64(domain)
    }

    const response = await this.vaultRequest<{ data?: { plaintext?: string } }>(
      'POST',
      `/v1/${this.#transitMount}/decrypt/${encodeURIComponent(keyName)}`,
      payload
    )

    const plaintextB64 = response.data?.plaintext
    if (!plaintextB64) {
      throw new Error(`Vault/OpenBao decrypt retornou payload vazio (${domain}).`)
    }

    const plaintextKey = Buffer.from(plaintextB64, 'base64')
    if (plaintextKey.length !== AES_256_KEY_BYTES) {
      plaintextKey.fill(0)
      throw new Error(`Vault/OpenBao decrypt retornou DEK com tamanho inválido (${domain}).`)
    }

    this.#readCache.set(domain, encryptedDataKey, plaintextKey, keyId)
    return { plaintextKey, keyId }
  }

  async healthCheck(): Promise<void> {
    for (const domain of ['financial', 'pii'] as const) {
      const keyName = this.keyNameFor(domain)
      const response = await this.vaultRequest<{
        data?: {
          latest_version?: number
          derived?: boolean
          supports_encryption?: boolean
          supports_decryption?: boolean
        }
      }>('GET', `/v1/${this.#transitMount}/keys/${encodeURIComponent(keyName)}`)

      const meta = response.data
      if (
        !meta ||
        typeof meta.latest_version !== 'number' ||
        meta.latest_version < 1 ||
        meta.supports_encryption === false ||
        meta.supports_decryption === false
      ) {
        throw new Error(
          `Chave Vault/OpenBao Transit "${keyName}" (${domain}) indisponível ou sem suporte a cifragem/decifragem.`
        )
      }

      this.#keyMeta[domain] = {
        latestVersion: meta.latest_version,
        derived: meta.derived === true,
      }
    }
  }

  close(): void {
    this.#readCache.clear()
    if (this.config.auth.mode !== 'token') {
      this.#cachedToken = null
      this.#tokenExpiresAt = 0
    }
  }

  private keyNameFor(domain: CipherDomain): string {
    return domain === 'financial' ? this.config.financialKeyName : this.config.piiKeyName
  }

  private versionFingerprint(domain: CipherDomain, version: number): string {
    return keyFingerprint(`vault:${this.#transitMount}:${this.keyNameFor(domain)}:v${version}`)
  }

  private contextBase64(domain: CipherDomain): string {
    return Buffer.from(`missionapp:${domain}`, 'utf8').toString('base64')
  }

  private parseCiphertextVersion(ciphertext: string, domain: CipherDomain): number {
    const match = VAULT_CIPHERTEXT_PATTERN.exec(ciphertext)
    if (!match) {
      throw new Error(`Ciphertext Vault/OpenBao Transit malformado (${domain}).`)
    }
    const version = Number.parseInt(match[1], 10)
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new Error(`Versão de chave Vault/OpenBao Transit inválida (${domain}).`)
    }
    return version
  }

  private async ensureAuthToken(forceRefresh = false): Promise<string> {
    if (this.config.auth.mode === 'token') {
      return this.config.auth.token
    }

    if (!forceRefresh && this.#cachedToken && this.#tokenExpiresAt > Date.now()) {
      return this.#cachedToken
    }

    if (this.config.auth.mode === 'approle') {
      const mount = sanitizeSegment(this.config.auth.authMount ?? 'approle')
      return this.authenticateAt(`/v1/auth/${mount}/login`, {
        role_id: this.config.auth.roleId,
        secret_id: this.config.auth.secretId,
      })
    }

    const mount = sanitizeSegment(this.config.auth.authMount ?? 'kubernetes')
    const jwtPath = this.config.auth.jwtPath ?? DEFAULT_K8S_JWT_PATH
    const rawJwt = await readFile(jwtPath, 'utf8')
    return this.authenticateAt(`/v1/auth/${mount}/login`, {
      role: this.config.auth.role,
      jwt: rawJwt.trim(),
    })
  }

  private async authenticateAt(path: string, body: Record<string, unknown>): Promise<string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.#namespace) {
      headers['x-vault-namespace'] = this.#namespace
    }

    const response = await fetch(`${this.#baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.#requestTimeoutMs),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`Vault/OpenBao auth falhou (${path}) com HTTP ${response.status}: ${text}`)
    }

    const parsed = (await response.json()) as {
      auth?: { client_token?: string; lease_duration?: number }
    }
    const token = parsed.auth?.client_token
    if (!token) {
      throw new Error(`Vault/OpenBao auth (${path}) não retornou client_token.`)
    }

    const leaseSeconds = parsed.auth?.lease_duration ?? 300
    const ttlMs = Math.max(5_000, Math.floor(leaseSeconds * 750))
    this.#cachedToken = token
    this.#tokenExpiresAt = Date.now() + ttlMs
    return token
  }

  private buildVaultHeaders(token: string, hasPayload: boolean): Record<string, string> {
    const headers: Record<string, string> = { 'x-vault-token': token }
    if (this.#namespace) {
      headers['x-vault-namespace'] = this.#namespace
    }
    if (hasPayload) {
      headers['content-type'] = 'application/json'
    }
    return headers
  }

  private async executeVaultAttempt<T>(
    method: 'GET' | 'POST',
    path: string,
    payload: Record<string, unknown> | undefined,
    canReauth: boolean
  ): Promise<VaultAttemptOutcome<T>> {
    const token = await this.ensureAuthToken(false)
    const headers = this.buildVaultHeaders(token, payload !== undefined)

    try {
      const response = await fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(this.#requestTimeoutMs),
      })

      if (response.ok) {
        return { kind: 'ok', data: (await response.json()) as T }
      }
      if (response.status === 403 && canReauth) {
        return { kind: 'reauth' }
      }

      const text = await response.text().catch(() => '')
      return {
        kind: 'error',
        error: new Error(
          `Vault/OpenBao ${method} ${path} falhou com HTTP ${response.status}: ${text}`
        ),
        retryable: RETRYABLE_HTTP_STATUSES.has(response.status),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        kind: 'error',
        error: new Error(`Vault/OpenBao ${method} ${path} falhou na comunicação: ${msg}`),
        retryable: true,
      }
    }
  }

  private async vaultRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    payload?: Record<string, unknown>
  ): Promise<T> {
    let reauthenticated = false

    for (let attempt = 1; attempt <= this.#maxRetries; attempt++) {
      const canReauth = !reauthenticated && this.config.auth.mode !== 'token'
      const outcome = await this.executeVaultAttempt<T>(method, path, payload, canReauth)

      if (outcome.kind === 'ok') return outcome.data
      if (outcome.kind === 'reauth') {
        reauthenticated = true
        await this.ensureAuthToken(true)
        continue
      }
      if (!outcome.retryable || attempt === this.#maxRetries) {
        throw outcome.error
      }

      await sleep(this.#retryBaseDelayMs * 2 ** (attempt - 1))
    }

    throw new Error(`Vault/OpenBao ${method} ${path} falhou.`)
  }
}
