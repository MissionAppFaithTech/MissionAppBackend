import EnvelopeReplayStoreUnavailableException from '#exceptions/shared/envelope_replay_store_unavailable_exception'
import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import cache from '#services/shared/cache/cache'
import env from '#start/env'
import { CompactEncrypt, compactDecrypt, importJWK } from 'jose'
import type { JWK } from 'jose'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
} from 'node:crypto'
import type { KeyObject } from 'node:crypto'

const ENVELOPE_ALG = 'RSA-OAEP-256'
const ENVELOPE_ENC = 'A256GCM'
const ENVELOPE_TYP = 'missionapp-pii+jwe'
const MAX_CLOCK_SKEW_SECONDS = 60
const MAX_ENVELOPE_LIFETIME_SECONDS = 600
const MIN_RSA_MODULUS_BITS = 2048
const MIN_RSA_MODULUS_BYTES = 256
const MAX_RSA_MODULUS_BYTES = 512
const MIN_RSA_EXPONENT = 65537n
const MIN_JTI_LENGTH = 16
const MAX_JTI_LENGTH = 128
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const MAX_IN_MEMORY_JTI_ENTRIES = 10_000

export type PublicEnvelopeKeyDescriptor = {
  kid: string
  alg: typeof ENVELOPE_ALG
  enc: typeof ENVELOPE_ENC
  jwk: JWK
  spkiSha256: string
}

export interface JtiReplayStore {
  /**
   * Reserva atomicamente o hash do `jti` por `ttlSeconds`.
   * @returns `true` se o `jti` é inédito; `false` se já foi consumido (replay).
   */
  consume(jtiHash: string, ttlSeconds: number): Promise<boolean>
}

/**
 * Store em memória limitado para testes unitários isolados (sem Dragonfly).
 */
export class InMemoryJtiReplayStore implements JtiReplayStore {
  readonly #entries = new Map<string, number>()

  async consume(jtiHash: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now()
    const existingExpiry = this.#entries.get(jtiHash)
    if (existingExpiry !== undefined && existingExpiry > now) {
      return false
    }

    this.pruneIfFull(now)
    this.#entries.set(jtiHash, now + ttlSeconds * 1000)
    return true
  }

  private pruneIfFull(now: number): void {
    if (this.#entries.size < MAX_IN_MEMORY_JTI_ENTRIES) return
    for (const [key, exp] of this.#entries.entries()) {
      if (exp <= now) this.#entries.delete(key)
    }
    if (this.#entries.size >= MAX_IN_MEMORY_JTI_ENTRIES) {
      const oldest = this.#entries.keys().next().value
      if (oldest) this.#entries.delete(oldest)
    }
  }
}

/**
 * Store distribuído no DragonflyDB (`SET NX EX`) — stateless entre múltiplas
 * réplicas em VPS ou Kubernetes/VKS. Em produção falha fechado (503) caso o
 * Dragonfly esteja indisponível.
 */
class DragonflyJtiReplayStore implements JtiReplayStore {
  async consume(jtiHash: string, ttlSeconds: number): Promise<boolean> {
    return cache.setIfAbsent(`security:jwe:jti:${jtiHash}`, '1', Math.max(1, ttlSeconds))
  }
}

type KeyEntry = {
  kid: string
  privateKey: KeyObject
  publicKey: KeyObject
  spkiSha256: string
}

type EnvelopeBody<T> = {
  purpose: string
  jti: string
  iat: number
  exp: number
  data: T
}

export type SecurityEnvelopeOptions = {
  primaryPrivateKeyBase64?: string
  previousPrivateKeysBase64?: string[]
  replayStore?: JtiReplayStore
  failClosedOnReplayStoreError?: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function parseBigEndianBigInt(bytes: Buffer): bigint {
  let result = 0n
  for (const byte of bytes) {
    result = (result << 8n) | BigInt(byte)
  }
  return result
}

function buildKeyEntry(privateKey: KeyObject, publicKey: KeyObject): KeyEntry {
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const spkiSha256 = createHash('sha256').update(spkiDer).digest('hex')
  return { kid: spkiSha256.slice(0, 16), privateKey, publicKey, spkiSha256 }
}

function decodePrivateKey(base64Pem: string): KeyEntry {
  const pem = Buffer.from(base64Pem.trim(), 'base64').toString('utf8')
  const privateKey = createPrivateKey(pem)
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('SECURITY_ENVELOPE_PRIVATE_KEY deve ser uma chave privada RSA PKCS#8.')
  }

  const modulusLength = privateKey.asymmetricKeyDetails?.modulusLength ?? 0
  if (modulusLength < MIN_RSA_MODULUS_BITS) {
    throw new Error(
      `SECURITY_ENVELOPE_PRIVATE_KEY exige RSA >= ${MIN_RSA_MODULUS_BITS} bits (recebido: ${modulusLength}).`
    )
  }

  return buildKeyEntry(privateKey, createPublicKey(privateKey))
}

function generateEphemeralKeyEntry(): KeyEntry {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return buildKeyEntry(privateKey, publicKey)
}

function assertValidClientRsaJwk(jwk: JWK): { n: string; e: string } {
  if (
    jwk.kty !== 'RSA' ||
    typeof jwk.n !== 'string' ||
    typeof jwk.e !== 'string' ||
    !BASE64URL_PATTERN.test(jwk.n) ||
    !BASE64URL_PATTERN.test(jwk.e)
  ) {
    throw new InvalidEncryptedEnvelopeException('Chave pública efêmera do cliente inválida.')
  }

  const modulusBytes = Buffer.from(jwk.n, 'base64url')
  if (modulusBytes.byteLength < MIN_RSA_MODULUS_BYTES) {
    throw new InvalidEncryptedEnvelopeException(
      'Chave pública efêmera do cliente exige RSA >= 2048 bits.'
    )
  }
  if (modulusBytes.byteLength > MAX_RSA_MODULUS_BYTES) {
    throw new InvalidEncryptedEnvelopeException(
      'Chave pública efêmera do cliente excede o limite máximo de 4096 bits.'
    )
  }

  const exponentBytes = Buffer.from(jwk.e, 'base64url')
  if (exponentBytes.byteLength === 0 || exponentBytes.byteLength > 8) {
    throw new InvalidEncryptedEnvelopeException('Expoente RSA da chave efêmera inválido.')
  }
  const exponent = parseBigEndianBigInt(exponentBytes)
  if (exponent < MIN_RSA_EXPONENT || exponent % 2n === 0n) {
    throw new InvalidEncryptedEnvelopeException(
      'Expoente RSA da chave efêmera deve ser ímpar e >= 65537.'
    )
  }

  return { n: jwk.n, e: jwk.e }
}

function assertValidEnvelopeClaims<T extends Record<string, unknown>>(
  raw: unknown,
  expectedPurpose: string,
  now: number
): EnvelopeBody<T> {
  if (!isPlainObject(raw) || raw.purpose !== expectedPurpose || !isPlainObject(raw.data)) {
    throw new InvalidEncryptedEnvelopeException()
  }

  const { jti, iat, exp } = raw
  if (typeof jti !== 'string' || jti.length < MIN_JTI_LENGTH || jti.length > MAX_JTI_LENGTH) {
    throw new InvalidEncryptedEnvelopeException()
  }

  const validTiming =
    typeof iat === 'number' &&
    typeof exp === 'number' &&
    Number.isFinite(iat) &&
    Number.isFinite(exp) &&
    exp > now &&
    iat <= now + MAX_CLOCK_SKEW_SECONDS &&
    exp - iat <= MAX_ENVELOPE_LIFETIME_SECONDS

  if (!validTiming) {
    throw new InvalidEncryptedEnvelopeException()
  }

  return raw as EnvelopeBody<T>
}

/**
 * Envelope criptográfico ponta-a-ponta (JWE `RSA-OAEP-256` + `A256GCM`) para
 * proteger PII confidencial entre o Browser e o Backend contra MITM e leitura
 * em texto plano no BFF (ADR-0046).
 *
 * - Escrita (Browser → BFF → Backend): valida header (`alg`, `enc`, `typ`),
 *   janela temporal (`iat`/`exp`), `purpose` esperado, payload objeto simples e
 *   uso único do `jti` (anti-replay distribuído no DragonflyDB, fail-closed em
 *   produção com HTTP 503 se indisponível).
 * - Leitura (Backend → BFF → Browser): valida chave pública efêmera do browser
 *   (RSA 2048–4096 bits, expoente ímpar >= 65537) e sela resposta com `jti`,
 *   `iat`, `exp` e `typ: missionapp-pii+jwe`.
 */
export class SecurityEnvelopeService {
  readonly #primary: KeyEntry
  readonly #keysByKid: Map<string, KeyEntry>
  readonly #replayStore: JtiReplayStore
  readonly #fallbackReplayStore = new InMemoryJtiReplayStore()
  readonly #failClosedOnReplayStoreError: boolean

  constructor(options?: SecurityEnvelopeOptions) {
    const primaryBase64 = options?.primaryPrivateKeyBase64?.trim()
    this.#primary = primaryBase64 ? decodePrivateKey(primaryBase64) : generateEphemeralKeyEntry()
    this.#keysByKid = new Map([[this.#primary.kid, this.#primary]])
    this.#replayStore = options?.replayStore ?? new InMemoryJtiReplayStore()
    this.#failClosedOnReplayStoreError =
      options?.failClosedOnReplayStoreError ?? env.get('NODE_ENV') === 'production'

    for (const previous of options?.previousPrivateKeysBase64 ?? []) {
      if (!previous.trim()) continue
      const entry = decodePrivateKey(previous)
      this.#keysByKid.set(entry.kid, entry)
    }
  }

  /**
   * Descritor público para o browser importar via Web Crypto e validar o
   * fingerprint `spkiSha256` pinado (proteção anti-MITM).
   */
  async publicKeyDescriptor(): Promise<PublicEnvelopeKeyDescriptor> {
    const jwk = this.#primary.publicKey.export({ format: 'jwk' }) as JWK
    return {
      kid: this.#primary.kid,
      alg: ENVELOPE_ALG,
      enc: ENVELOPE_ENC,
      jwk: {
        ...jwk,
        kid: this.#primary.kid,
        alg: ENVELOPE_ALG,
        use: 'enc',
        key_ops: ['encrypt'],
      },
      spkiSha256: this.#primary.spkiSha256,
    }
  }

  /**
   * Abre um JWE compacto enviado pelo browser através do BFF, validando chave,
   * algoritmo, `typ`, janela temporal (`iat`/`exp`), `purpose` esperado e
   * unicidade do `jti` (anti-replay de uso único).
   *
   * @throws {InvalidEncryptedEnvelopeException} Envelope inválido, expirado, replayed ou com purpose divergente.
   * @throws {EnvelopeReplayStoreUnavailableException} Store anti-replay indisponível em modo fail-closed.
   */
  async unseal<T extends Record<string, unknown>>(
    compactJwe: string,
    expectedPurpose: string
  ): Promise<T> {
    if (!compactJwe || typeof compactJwe !== 'string') {
      throw new InvalidEncryptedEnvelopeException()
    }

    const parts = compactJwe.split('.')
    if (parts.length !== 5 || parts.some((segment) => !BASE64URL_PATTERN.test(segment))) {
      throw new InvalidEncryptedEnvelopeException()
    }

    const { plaintext, protectedHeader } = await this.decryptCompactJwe(compactJwe, parts[0])
    if (
      protectedHeader.alg !== ENVELOPE_ALG ||
      protectedHeader.enc !== ENVELOPE_ENC ||
      protectedHeader.typ !== ENVELOPE_TYP
    ) {
      throw new InvalidEncryptedEnvelopeException()
    }

    const parsedRaw = this.parsePlaintextJson(plaintext)
    const now = Math.floor(Date.now() / 1000)
    const parsed = assertValidEnvelopeClaims<T>(parsedRaw, expectedPurpose, now)

    const ttlSeconds = Math.max(1, Math.ceil(parsed.exp - now + MAX_CLOCK_SKEW_SECONDS))
    const jtiHash = createHash('sha256').update(`${expectedPurpose}:${parsed.jti}`).digest('hex')

    const fresh = await this.consumeJti(jtiHash, ttlSeconds)
    if (!fresh) {
      throw new InvalidEncryptedEnvelopeException(
        'Envelope criptografado já utilizado (replay detectado).'
      )
    }

    return parsed.data
  }

  /**
   * Sela campos confidenciais de leitura para a chave pública efêmera do
   * browser (`x-client-encryption-key`), garantindo que o BFF veja apenas JWE.
   *
   * @throws {InvalidEncryptedEnvelopeException} Chave pública efêmera inválida, fraca ou excessiva (DoS).
   */
  async sealForClient(
    clientPublicJwk: JWK,
    data: Record<string, unknown>,
    purpose: string
  ): Promise<string> {
    const { n, e } = assertValidClientRsaJwk(clientPublicJwk)

    try {
      const publicKey = await importJWK({ kty: 'RSA', n, e }, ENVELOPE_ALG)
      const now = Math.floor(Date.now() / 1000)
      const body: EnvelopeBody<Record<string, unknown>> = {
        purpose,
        jti: randomUUID(),
        iat: now,
        exp: now + 300,
        data,
      }

      return await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(body)))
        .setProtectedHeader({ alg: ENVELOPE_ALG, enc: ENVELOPE_ENC, typ: ENVELOPE_TYP })
        .encrypt(publicKey)
    } catch {
      throw new InvalidEncryptedEnvelopeException('Chave pública efêmera do cliente inválida.')
    }
  }

  private async decryptCompactJwe(
    compactJwe: string,
    encodedHeader: string
  ): Promise<{
    plaintext: Uint8Array
    protectedHeader: { alg?: string; enc?: string; typ?: string }
  }> {
    for (const entry of this.resolveCandidates(encodedHeader)) {
      try {
        const result = await compactDecrypt(compactJwe, entry.privateKey, {
          keyManagementAlgorithms: [ENVELOPE_ALG],
          contentEncryptionAlgorithms: [ENVELOPE_ENC],
        })
        return { plaintext: result.plaintext, protectedHeader: result.protectedHeader }
      } catch {
        continue
      }
    }
    throw new InvalidEncryptedEnvelopeException()
  }

  private parsePlaintextJson(plaintext: Uint8Array): unknown {
    try {
      return JSON.parse(new TextDecoder().decode(plaintext))
    } catch {
      throw new InvalidEncryptedEnvelopeException()
    }
  }

  private async consumeJti(jtiHash: string, ttlSeconds: number): Promise<boolean> {
    try {
      return await this.#replayStore.consume(jtiHash, ttlSeconds)
    } catch {
      if (this.#failClosedOnReplayStoreError) {
        throw new EnvelopeReplayStoreUnavailableException()
      }
      return this.#fallbackReplayStore.consume(jtiHash, ttlSeconds)
    }
  }

  private resolveCandidates(encodedHeader: string): KeyEntry[] {
    try {
      const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as {
        kid?: string
      }
      if (header.kid && this.#keysByKid.has(header.kid)) {
        return [this.#keysByKid.get(header.kid)!]
      }
    } catch {
      // fallback para tentativa sequencial
    }
    return [...this.#keysByKid.values()]
  }
}

let singleton: SecurityEnvelopeService | null = null

/**
 * Instância compartilhada da aplicação (usa DragonflyDB para anti-replay `jti`
 * entre múltiplas réplicas e mantém o mesmo par efêmero em dev/test).
 */
export function getSecurityEnvelopeService(): SecurityEnvelopeService {
  if (!singleton) {
    const primary = env.get('SECURITY_ENVELOPE_PRIVATE_KEY')?.release()
    const previous = (env.get('SECURITY_ENVELOPE_PREVIOUS_PRIVATE_KEYS')?.release() ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)

    singleton = new SecurityEnvelopeService({
      primaryPrivateKeyBase64: primary,
      previousPrivateKeysBase64: previous,
      replayStore: new DragonflyJtiReplayStore(),
      failClosedOnReplayStoreError: env.get('NODE_ENV') === 'production',
    })
  }

  return singleton
}

export function resetSecurityEnvelopeServiceForTests(): void {
  singleton = null
}
