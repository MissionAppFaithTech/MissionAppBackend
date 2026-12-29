import type { CapsuleLinks } from '#types/services/auth/session'
import type { KeyRing } from '#utils/key_ring'
import { equalBytes, refreshDigest } from '#utils/session_secret'
import { CompactEncrypt, compactDecrypt, errors } from 'jose'

const ALGORITHM = 'dir'
const ENCRYPTION = 'A256GCM'
const TYPE = 'ma-refresh-recovery+jwe'
const VERSION = 1
const KEY_BYTES = 32

/** O que prende a cópia a uma troca. A ordem é fixa: o texto inteiro é comparado. */
const describe = (links: CapsuleLinks): string =>
  JSON.stringify([
    VERSION,
    links.userId,
    links.familyId,
    links.contextId,
    links.writerEpoch,
    links.binding.toString('hex'),
    links.browserKey.toString('hex'),
    links.generation,
    links.previousDigest,
    links.accessTokenId,
  ])

/**
 * Cópia cifrada do segredo de uma renovação (ADR-0050), para entregá-lo de novo se a
 * resposta se perder. Vive 30 s no escritor, que nunca vê a chave nem o segredo, e não
 * aparece no banco, em logs ou em filas.
 */
export class RefreshCapsuleService {
  readonly #ring: KeyRing

  /**
   * @param ring Chaves só desta finalidade (`refreshRecoveryKeys`).
   * @throws {Error} Chave sem os 32 bytes que o AES-256 exige.
   */
  constructor(ring: KeyRing) {
    if ([...ring.keys.values()].some((key) => key.length !== KEY_BYTES)) {
      throw new Error('REFRESH_RECOVERY_KEYS_JSON só aceita chaves de 32 bytes.')
    }
    this.#ring = ring
  }

  /**
   * @param secret Segredo novo.
   * @param links A troca que o cria.
   * @returns A cópia, que só abre com os mesmos vínculos.
   * @example
   * const capsule = await capsules.seal(refreshToken, links)
   */
  seal(secret: string, links: CapsuleLinks): Promise<string> {
    const { keys, activeKid } = this.#ring
    return new CompactEncrypt(Buffer.from(JSON.stringify({ links: describe(links), secret })))
      .setProtectedHeader({ alg: ALGORITHM, enc: ENCRYPTION, typ: TYPE, kid: activeKid })
      .encrypt(keys.get(activeKid)!)
  }

  /**
   * @param capsule Cópia devolvida pelo escritor.
   * @param links A troca de quem a pede.
   * @param digest Resumo do segredo que o escritor diz valer agora.
   * @returns O segredo, ou `null` se a cópia não é desta troca ou a chave não é conhecida.
   *          É uma falha de operação: nunca indica roubo.
   * @example
   * const secret = await capsules.open(outcome.capsule, links, outcome.secretDigest)
   */
  async open(capsule: string, links: CapsuleLinks, digest: string): Promise<string | null> {
    const content = await this.#decrypt(capsule)
    const expected = Buffer.from(describe(links))
    if (!content || !equalBytes(Buffer.from(String(content.links)), expected)) return null
    const secret = String(content.secret)
    const actual = refreshDigest(secret)
    return actual && equalBytes(Buffer.from(actual), Buffer.from(digest)) ? secret : null
  }

  async #decrypt(capsule: string): Promise<{ links?: unknown; secret?: unknown } | null> {
    try {
      const { plaintext, protectedHeader } = await compactDecrypt(
        capsule,
        ({ kid }) => this.#keyOf(kid),
        { keyManagementAlgorithms: [ALGORITHM], contentEncryptionAlgorithms: [ENCRYPTION] }
      )
      if (protectedHeader.typ !== TYPE) return null
      return JSON.parse(Buffer.from(plaintext).toString('utf8'))
    } catch (error) {
      if (error instanceof errors.JOSEError) return null
      throw error
    }
  }

  #keyOf(kid: string | undefined): Uint8Array {
    const key = kid === undefined ? undefined : this.#ring.keys.get(kid)
    if (!key) throw new errors.JOSEError('kid desconhecido')
    return key
  }
}
