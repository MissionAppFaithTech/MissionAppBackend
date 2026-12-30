const MIN_SECRET_LENGTH = 32
const MIN_DISTINCT_CHARS = 8

/**
 * Recusa um segredo ausente, curto ou repetitivo.
 *
 * @param name Variável de ambiente, para a mensagem.
 * @param value Valor configurado.
 * @throws {Error} Segredo ausente ou fraco.
 * @example
 * assertStrongSecret('BFF_SHARED_SECRET', env.get('BFF_SHARED_SECRET'))
 */
export function assertStrongSecret(
  name: string,
  value: string | undefined
): asserts value is string {
  const secret = value?.trim() ?? ''
  if (secret.length < MIN_SECRET_LENGTH || new Set(secret).size < MIN_DISTINCT_CHARS) {
    throw new Error(
      `${name} é obrigatória em produção, com no mínimo ${MIN_SECRET_LENGTH} caracteres de alta entropia.`
    )
  }
}
