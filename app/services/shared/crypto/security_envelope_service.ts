import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import env from '#start/env'
import { CompactEncrypt, compactDecrypt, importJWK } from 'jose'
import type { JWK } from 'jose'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

const ENVELOPE_ALG = 'RSA-OAEP-256'
const ENVELOPE_ENC = 'A256GCM'
const MAX_CLOCK_SKEW_SECONDS = 60
const MAX_ENVELOPE_LIFETIME_SECONDS = 600

export type PublicEnvelopeKeyDescriptor = {
  kid: string
  alg: typeof ENVELOPE_ALG
  enc: typeof ENVELOPE_ENC
  jwk: JWK
  spkiSha256: string
}

type KeyEntry = {
  kid: string
  privateKey: KeyObject
  publicKey: KeyObject
  spkiSha256: string
}

type EnvelopeBody<T> = {
  purpose: string
  iat: number
  exp: number
  data: T
}

export type SecurityEnvelopeOptions = {
  primaryPrivateKeyBase64?: string
  previousPrivateKeysBase64?: string[]
}

function decodePrivateKey(base64Pem: string): KeyEntry {
  const pem = Buffer.from(base64Pem.trim(), 'base64').toString('utf8')
  const privateKey = createPrivateKey(pem)
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('SECURITY_ENVELOPE_PRIVATE_KEY deve ser uma chave privada RSA PKCS#8.')
  }

  const publicKey = createPublicKey(privateKey)
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const spkiSha256 = createHash('sha256').update(spkiDer).digest('hex')
  const kid = spkiSha256.slice(0, 16)

  return { kid, privateKey, publicKey, spkiSha256 }
}

function generateEphemeralKeyEntry(): KeyEntry {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const spkiSha256 = createHash('sha256').update(spkiDer).digest('hex')
  const kid = spkiSha256.slice(0, 16)
  return { kid, privateKey, publicKey, spkiSha256 }
}

/**
 * Envelope criptográfico ponta-a-ponta (JWE `RSA-OAEP-256` + `A256GCM`) para
 * proteger PII confidencial entre o Browser e o Backend contra MITM e leitura
 * em texto plano no BFF (ADR-0045).
 *
 * - Escrita (Browser → BFF → Backend): o browser cifra com a chave pública
 *   publicada aqui (validada por fingerprint SPKI pinado) e o BFF repassa
 *   apenas o JWE opaco. O backend valida `purpose`, `iat` e `exp` contra replay.
 * - Leitura (Backend → BFF → Browser): o browser envia sua chave pública
 *   efêmera (`x-client-encryption-key`) e o backend sela os campos confidenciais
 *   para ela, impedindo leitura em claro pelo BFF.
 */
export class SecurityEnvelopeService {
  readonly #primary: KeyEntry
  readonly #keysByKid: Map<string, KeyEntry>

  constructor(options?: SecurityEnvelopeOptions) {
    const primaryBase64 = options?.primaryPrivateKeyBase64?.trim()
    this.#primary = primaryBase64 ? decodePrivateKey(primaryBase64) : generateEphemeralKeyEntry()
    this.#keysByKid = new Map([[this.#primary.kid, this.#primary]])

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
   * algoritmo, janela temporal (`iat`/`exp`) e `purpose` esperado.
   *
   * @throws {InvalidEncryptedEnvelopeException} Envelope inválido, expirado ou com purpose divergente.
   */
  async unseal<T extends Record<string, unknown>>(
    compactJwe: string,
    expectedPurpose: string
  ): Promise<T> {
    if (!compactJwe || typeof compactJwe !== 'string') {
      throw new InvalidEncryptedEnvelopeException()
    }

    const candidates = this.resolveCandidates(compactJwe)
    let plaintext: Uint8Array | null = null

    for (const entry of candidates) {
      try {
        const result = await compactDecrypt(compactJwe, entry.privateKey, {
          keyManagementAlgorithms: [ENVELOPE_ALG],
          contentEncryptionAlgorithms: [ENVELOPE_ENC],
        })
        plaintext = result.plaintext
        break
      } catch {
        continue
      }
    }

    if (!plaintext) {
      throw new InvalidEncryptedEnvelopeException()
    }

    let parsed: EnvelopeBody<T>
    try {
      parsed = JSON.parse(new TextDecoder().decode(plaintext)) as EnvelopeBody<T>
    } catch {
      throw new InvalidEncryptedEnvelopeException()
    }

    const now = Math.floor(Date.now() / 1000)
    if (
      parsed.purpose !== expectedPurpose ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= now ||
      parsed.iat > now + MAX_CLOCK_SKEW_SECONDS ||
      parsed.exp - parsed.iat > MAX_ENVELOPE_LIFETIME_SECONDS ||
      !parsed.data ||
      typeof parsed.data !== 'object'
    ) {
      throw new InvalidEncryptedEnvelopeException()
    }

    return parsed.data
  }

  /**
   * Sela campos confidenciais de leitura para a chave pública efêmera do
   * browser (`x-client-encryption-key`), garantindo que o BFF veja apenas JWE.
   *
   * @throws {InvalidEncryptedEnvelopeException} Chave pública efêmera inválida ou fraca.
   */
  async sealForClient(
    clientPublicJwk: JWK,
    data: Record<string, unknown>,
    purpose: string
  ): Promise<string> {
    if (clientPublicJwk.kty !== 'RSA' || !clientPublicJwk.n || !clientPublicJwk.e) {
      throw new InvalidEncryptedEnvelopeException('Chave pública efêmera do cliente inválida.')
    }

    // NOTE: rejeita chaves RSA abaixo de 2048 bits (`n` em base64url < 342 chars)
    if (Buffer.from(clientPublicJwk.n, 'base64url').byteLength < 256) {
      throw new InvalidEncryptedEnvelopeException(
        'Chave pública efêmera do cliente exige RSA >= 2048 bits.'
      )
    }

    try {
      const publicKey = await importJWK(
        { kty: 'RSA', n: clientPublicJwk.n, e: clientPublicJwk.e },
        ENVELOPE_ALG
      )
      const now = Math.floor(Date.now() / 1000)
      const body: EnvelopeBody<Record<string, unknown>> = {
        purpose,
        iat: now,
        exp: now + 300,
        data,
      }

      return await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(body)))
        .setProtectedHeader({ alg: ENVELOPE_ALG, enc: ENVELOPE_ENC, typ: 'missionapp-pii+jwe' })
        .encrypt(publicKey)
    } catch {
      throw new InvalidEncryptedEnvelopeException('Chave pública efêmera do cliente inválida.')
    }
  }

  private resolveCandidates(compactJwe: string): KeyEntry[] {
    const [encodedHeader] = compactJwe.split('.')
    if (encodedHeader) {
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
    }
    return [...this.#keysByKid.values()]
  }
}

let singleton: SecurityEnvelopeService | null = null

/**
 * Instância compartilhada da aplicação (mantém o mesmo par efêmero em dev/test
 * durante todo o ciclo de vida do processo).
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
    })
  }

  return singleton
}
