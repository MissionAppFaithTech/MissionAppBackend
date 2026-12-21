import env from '#start/env'
import { createHmac } from 'node:crypto'

/**
 * Índice cego (blind index) determinístico via HMAC-SHA256 com chave própria
 * (`PII_BLIND_INDEX_KEY`), independente de `PII_ENCRYPTION_KEY` (ADR-0046).
 *
 * Permite buscas exatas (`WHERE email_hash = ?`) e constraints `UNIQUE` no
 * PostgreSQL enquanto as colunas reais (`email`, `identity_document`) ficam
 * cifradas com AES-256-GCM. Rotacionar `PII_ENCRYPTION_KEY` não invalida os
 * índices cegos existentes.
 */
export class BlindIndex {
  readonly #key: string

  constructor(secretKey?: string) {
    this.#key = secretKey ?? env.get('PII_BLIND_INDEX_KEY').release()
  }

  /**
   * Hash determinístico de e-mail normalizado (`trim().toLowerCase()`).
   */
  email(value: string): string {
    return this.hash('user.email', value.trim().toLowerCase())
  }

  /**
   * Hash determinístico do par `(identityType, identityDocument)` já normalizado.
   */
  identityDocument(identityType: string, document: string): string {
    return this.hash(
      'missionary.identity_document',
      `${identityType.trim().toUpperCase()}:${document.trim().toUpperCase()}`
    )
  }

  private hash(domain: string, normalizedValue: string): string {
    return createHmac('sha256', this.#key).update(`${domain}:${normalizedValue}`).digest('hex')
  }
}
