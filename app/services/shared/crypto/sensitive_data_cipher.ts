import env from '#start/env'
import encryption from '@adonisjs/core/services/encryption'
import { createHash } from 'node:crypto'

export type CipherDomain = 'financial' | 'pii'

const KID_PREFIX_PATTERN = /^k:([0-9a-f]{8}):(.+)$/s

/**
 * Fingerprint determinístico curto (8 hex = 32 bits) da chave ativa, usado
 * apenas para identificar se um ciphertext precisa de re-criptografia durante
 * uma rotação (ADR-0043 / ADR-0046). Não expõe material de chave.
 */
export function keyFingerprint(secret: string): string {
  return createHash('sha256').update(`missionapp:kid:v1:${secret}`).digest('hex').slice(0, 8)
}

function activeKeyFor(domain: CipherDomain): string {
  const secret =
    domain === 'financial'
      ? env.get('FINANCIAL_DATA_ENCRYPTION_KEY')?.release()
      : env.get('PII_ENCRYPTION_KEY')?.release()
  if (!secret) {
    const varName = domain === 'financial' ? 'FINANCIAL_DATA_ENCRYPTION_KEY' : 'PII_ENCRYPTION_KEY'
    throw new Error(
      `${varName} não configurada: necessária apenas para decifrar tokens legados k:<kid>:`
    )
  }
  return secret
}

/**
 * Módulo profundo de criptografia em repouso (AES-256-GCM + `kid` + AAD).
 *
 * Cada ciphertext é amarrado ao tipo de entidade, id da linha e nome da coluna
 * pelo `purpose` (AAD do GCM): copiar um valor cifrado para outra linha ou
 * outra coluna falha na verificação da tag GCM. O prefixo `k:<kid>:` permite
 * identificar registros cifrados com chaves anteriores durante rotações, sem
 * quebrar a leitura de ciphertexts legados sem prefixo (ADR-0043).
 */
export class SensitiveDataCipher {
  readonly #activeKid: string

  constructor(
    private readonly domain: CipherDomain,
    private readonly entity: string,
    private readonly entityId: string
  ) {
    this.#activeKid = keyFingerprint(activeKeyFor(domain))
  }

  /**
   * Cifra o valor com a chave ativa do domínio e prefixa o `kid` corrente.
   */
  encrypt(field: string, value: string | null): string | null {
    if (value === null) return null

    const ciphertext = encryption
      .use(this.domain)
      .encrypt(value, { purpose: this.purposeOf(field) })
    return `k:${this.#activeKid}:${ciphertext}`
  }

  /**
   * Decifra o valor validando AAD (`entity:entityId:field`). Aceita tanto o
   * formato versionado (`k:<kid>:<ct>`) quanto ciphertexts legados sem prefixo.
   * Falha fechado lançando `Error` em caso de chave errada ou adulteração.
   *
   * @throws {Error} Valor gravado que não descriptografa.
   */
  decrypt(field: string, value: string | null): string | null {
    if (value === null) return null

    const raw = this.unwrapToken(value).ciphertext
    const plain = encryption.use(this.domain).decrypt<string>(raw, this.purposeOf(field))
    if (typeof plain !== 'string') {
      throw new Error(
        `Dado cifrado ilegível em ${this.entity} (id ${this.entityId}, campo ${field})`
      )
    }

    return plain
  }

  /**
   * Informa se o valor armazenado usa formato legado ou chave antiga e deve
   * ser re-criptografado pela rotina `node ace security:reencrypt`.
   */
  needsReencryption(value: string | null): boolean {
    if (value === null) return false
    const { kid } = this.unwrapToken(value)
    return kid !== this.#activeKid
  }

  private unwrapToken(token: string): { kid: string | null; ciphertext: string } {
    const match = KID_PREFIX_PATTERN.exec(token)
    if (!match) {
      return { kid: null, ciphertext: token }
    }
    return { kid: match[1], ciphertext: match[2] }
  }

  private purposeOf(field: string): string {
    return `${this.entity}:${this.entityId}:${field}`
  }
}
