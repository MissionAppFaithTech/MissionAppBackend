import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'

/** Colunas de `financial_configs` gravadas cifradas. */
export type EncryptedFinancialField =
  'pixKey' | 'agency' | 'accountNumber' | 'holderName' | 'holderDocument'

/**
 * Cifra e decifra os dados bancários de um missionário usando KMS Envelope
 * Encryption (AES-256-GCM + DEK por registro + AAD amarrada ao missionário e
 * coluna — NF 1.1, ADR-0043).
 *
 * Mantém leitura retrocompatível com ciphertexts legados sem prefixo e
 * tokens `k:<kid>:...` para migração sem downtime via `security:reencrypt`.
 */
export class FinancialDataCipher {
  readonly #cipher = getKmsEnvelopeCipher()

  constructor(private readonly missionaryId: string) {}

  async encrypt(field: EncryptedFinancialField, value: string | null): Promise<string | null> {
    if (value === null) return null
    return this.#cipher.seal('financial', 'financial_config', this.missionaryId, field, value)
  }

  /**
   * Falha alto em vez de devolver `null`: tratar o valor como "não configurado"
   * esconderia o problema e mandaria o apoiador para um método vazio.
   *
   * @throws {Error} Valor gravado que não descriptografa.
   */
  async decrypt(field: EncryptedFinancialField, value: string | null): Promise<string | null> {
    if (value === null) return null
    return this.#cipher.open('financial', 'financial_config', this.missionaryId, field, value)
  }

  needsReencryption(value: string | null): boolean {
    return this.#cipher.needsReencryption('financial', value)
  }
}
