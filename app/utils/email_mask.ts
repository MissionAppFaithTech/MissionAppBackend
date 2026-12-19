const MASK = '***'

/**
 * Mascara um e-mail para exibição em avisos de segurança: mantém o domínio e
 * o começo do nome (dois caracteres, ou um se o nome for curto) e troca o
 * resto por uma máscara de tamanho fixo, que não revela o comprimento do nome.
 *
 * @param email Endereço completo.
 * @returns O endereço mascarado; sem `@`, só a máscara.
 * @example
 * emailMask('joao.silva@example.com') // 'jo***@example.com'
 */
export function emailMask(email: string): string {
  const at = email.lastIndexOf('@')
  if (at <= 0) return MASK

  const local = email.slice(0, at)
  const visible = local.length > 2 ? 2 : 1
  return `${local.slice(0, visible)}${MASK}${email.slice(at)}`
}
