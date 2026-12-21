import env from '#start/env'
import { createHmac } from 'node:crypto'

function parsePreviousKeys(secret: { release(): string } | undefined): string[] {
  return (secret?.release() ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean)
}

/**
 * Índice cego (blind index) determinístico via HMAC-SHA256 com chave própria
 * (`PII_BLIND_INDEX_KEY`), independente de `PII_ENCRYPTION_KEY` (ADR-0046).
 *
 * - Permite buscas exatas (`WHERE email_hash IN (...)`) e constraints `UNIQUE`
 *   no PostgreSQL enquanto as colunas reais (`email`, `identity_document`)
 *   ficam cifradas com AES-256-GCM.
 * - Suporta rotação sem downtime via `PII_BLIND_INDEX_PREVIOUS_KEYS`: gravações
 *   sempre escrevem o hash da chave ativa, enquanto leituras podem aceitar
 *   hashes gerados por chaves anteriores durante a janela de re-hash.
 */
export class BlindIndex {
  readonly #key: string
  readonly #previousKeys: string[]

  constructor(secretKey?: string, previousKeys?: string[]) {
    this.#key = secretKey ?? env.get('PII_BLIND_INDEX_KEY').release()
    this.#previousKeys =
      previousKeys ?? (secretKey ? [] : parsePreviousKeys(env.get('PII_BLIND_INDEX_PREVIOUS_KEYS')))
  }

  /**
   * Hash determinístico de e-mail normalizado (`trim().toLowerCase()`) com a chave ativa.
   */
  email(value: string): string {
    return this.hashWithKey(this.#key, 'user.email', value.trim().toLowerCase())
  }

  /**
   * Todos os hashes candidatos de e-mail (chave ativa + `PII_BLIND_INDEX_PREVIOUS_KEYS`)
   * para consultas sem downtime durante rotação da chave de blind index.
   */
  emailCandidates(value: string): string[] {
    const normalized = value.trim().toLowerCase()
    return this.uniqueCandidates('user.email', normalized)
  }

  /**
   * Hash determinístico do par `(identityType, identityDocument)` com a chave ativa.
   */
  identityDocument(identityType: string, document: string): string {
    return this.hashWithKey(
      this.#key,
      'missionary.identity_document',
      `${identityType.trim().toUpperCase()}:${document.trim().toUpperCase()}`
    )
  }

  /**
   * Todos os hashes candidatos de documento (chave ativa + chaves anteriores).
   */
  identityDocumentCandidates(identityType: string, document: string): string[] {
    const normalized = `${identityType.trim().toUpperCase()}:${document.trim().toUpperCase()}`
    return this.uniqueCandidates('missionary.identity_document', normalized)
  }

  private uniqueCandidates(domain: string, normalizedValue: string): string[] {
    const hashes = new Set<string>([this.hashWithKey(this.#key, domain, normalizedValue)])
    for (const prev of this.#previousKeys) {
      hashes.add(this.hashWithKey(prev, domain, normalizedValue))
    }
    return [...hashes]
  }

  private hashWithKey(key: string, domain: string, normalizedValue: string): string {
    return createHmac('sha256', key).update(`${domain}:${normalizedValue}`).digest('hex')
  }
}
