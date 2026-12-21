import { keyFingerprint } from '#services/shared/crypto/sensitive_data_cipher'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type {
  DataKeyResult,
  DecryptedDataKeyResult,
  KeyManagementProvider,
} from './key_management_provider.ts'

type DomainKeyConfig = {
  activeKey: string
  previousKeys: string[]
}

export type LocalEnvKmsConfig = Record<CipherDomain, DomainKeyConfig>

type DerivedKek = {
  kid: string
  key: Buffer
}

function deriveKek(domain: CipherDomain, secret: string): DerivedKek {
  const kid = keyFingerprint(secret)
  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), `kms:local:v1:${domain}`, 32)
  )
  return { kid, key }
}

/**
 * Adapter local de KMS (`KMS_DRIVER=local`): envolve DEKs de 256 bits usando
 * KEKs derivadas por HKDF-SHA256 das chaves de ambiente, com suporte a
 * múltiplas gerações (`previousKeys`) para rotação sem downtime.
 */
export class LocalEnvKmsAdapter implements KeyManagementProvider {
  readonly driver = 'local' as const
  readonly #active: Record<CipherDomain, DerivedKek>
  readonly #byKid: Record<CipherDomain, Map<string, DerivedKek>>

  constructor(config: LocalEnvKmsConfig) {
    const financialActive = deriveKek('financial', config.financial.activeKey)
    const piiActive = deriveKek('pii', config.pii.activeKey)

    this.#active = {
      financial: financialActive,
      pii: piiActive,
    }

    this.#byKid = {
      financial: new Map([[financialActive.kid, financialActive]]),
      pii: new Map([[piiActive.kid, piiActive]]),
    }

    for (const prev of config.financial.previousKeys) {
      const derived = deriveKek('financial', prev)
      this.#byKid.financial.set(derived.kid, derived)
    }
    for (const prev of config.pii.previousKeys) {
      const derived = deriveKek('pii', prev)
      this.#byKid.pii.set(derived.kid, derived)
    }
  }

  activeKeyId(domain: CipherDomain): string {
    return this.#active[domain].kid
  }

  async generateDataKey(domain: CipherDomain): Promise<DataKeyResult> {
    const kek = this.#active[domain]
    const dek = randomBytes(32)
    const iv = randomBytes(12)

    const cipher = createCipheriv('aes-256-gcm', kek.key, iv)
    cipher.setAAD(Buffer.from(`kms:local:${domain}:${kek.kid}`, 'utf8'))
    const wrapped = Buffer.concat([cipher.update(dek), cipher.final()])
    const tag = cipher.getAuthTag()

    const encryptedDataKey = [
      kek.kid,
      iv.toString('base64url'),
      wrapped.toString('base64url'),
      tag.toString('base64url'),
    ].join('.')

    return {
      plaintextKey: dek,
      encryptedDataKey,
      keyId: kek.kid,
    }
  }

  async decryptDataKey(
    domain: CipherDomain,
    encryptedDataKey: string
  ): Promise<DecryptedDataKeyResult> {
    const parts = encryptedDataKey.split('.')
    if (parts.length !== 4) {
      throw new Error(`Envelope DEK malformado no LocalEnvKmsAdapter (${domain})`)
    }

    const [kid, ivB64, ctB64, tagB64] = parts
    const kek = this.#byKid[domain].get(kid)
    if (!kek) {
      throw new Error(`Chave KEK "${kid}" não encontrada para o domínio ${domain}`)
    }

    const decipher = createDecipheriv('aes-256-gcm', kek.key, Buffer.from(ivB64, 'base64url'))
    decipher.setAAD(Buffer.from(`kms:local:${domain}:${kid}`, 'utf8'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'))

    const dek = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()])
    return { plaintextKey: dek, keyId: kid }
  }

  async healthCheck(): Promise<void> {
    for (const domain of ['financial', 'pii'] as const) {
      const generated = await this.generateDataKey(domain)
      const unwrapped = await this.decryptDataKey(domain, generated.encryptedDataKey)
      if (!unwrapped.plaintextKey.equals(generated.plaintextKey)) {
        throw new Error(`Falha no healthcheck do LocalEnvKmsAdapter (${domain})`)
      }
    }
  }
}
