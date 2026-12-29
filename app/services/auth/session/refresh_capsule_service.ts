import type { CapsuleLinks } from '#types/services/auth/session'
import type { KeyRing } from '#utils/key_ring'
import { equalBytes, refreshDigest } from '#utils/session_secret'
import { CompactEncrypt, compactDecrypt, errors } from 'jose'

const ALGORITHM = 'dir'
const ENCRYPTION = 'A256GCM'
const TYPE = 'ma-refresh-recovery+jwe'
const VERSION = 1
/** Conteúdo da cópia de prova, sem nenhum dado de usuário. */
const PROBE = 'prova'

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

  /** @param ring Chaves só desta finalidade (`refreshRecoveryKeys`). */
  constructor(ring: KeyRing) {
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
    return this.#encrypt({ links: describe(links), secret }, this.#ring.activeKid)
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

  /** `kid` de cada chave que esta réplica conhece. */
  get kids(): string[] {
    return [...this.#ring.keys.keys()]
  }

  /**
   * Cópia de prova, para as réplicas descobrirem se têm mesmo a mesma chave.
   *
   * @param kid Chave que a cifra.
   * @returns A cópia, sem nenhum dado de usuário.
   * @example
   * const probe = await capsules.sealProbe('r1')
   */
  sealProbe(kid: string): Promise<string> {
    return this.#encrypt({ links: PROBE }, kid)
  }

  /**
   * @param probe Cópia de prova feita por qualquer réplica.
   * @returns `false` se a chave desta réplica com aquele `kid` é outra.
   * @example
   * const agrees = await capsules.opensProbe(probe)
   */
  async opensProbe(probe: string): Promise<boolean> {
    const content = await this.#decrypt(probe)
    return content?.links === PROBE
  }

  #encrypt(content: { links: string; secret?: string }, kid: string): Promise<string> {
    return new CompactEncrypt(Buffer.from(JSON.stringify(content)))
      .setProtectedHeader({ alg: ALGORITHM, enc: ENCRYPTION, typ: TYPE, kid })
      .encrypt(this.#keyOf(kid))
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
