import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Compara dois segredos em tempo constante.
 *
 * @param received O que veio no pedido.
 * @param expected O valor configurado.
 * @returns `true` quando são iguais.
 * @example
 * if (!sameSecret(received, expected)) throw new BffOnlyException()
 */
export function sameSecret(received: string, expected: string): boolean {
  // NOTE: compara digests de tamanho fixo — timingSafeEqual exige buffers do mesmo
  // tamanho e o tamanho do segredo não deve vazar pelo tempo de resposta.
  const a = createHash('sha256').update(received).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}
