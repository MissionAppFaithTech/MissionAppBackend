/**
 * Lê um número da resposta de `INFO` do Dragonfly.
 *
 * @param info Texto da resposta.
 * @param field Nome do campo.
 * @returns O valor.
 * @throws {Error} A resposta não traz o campo.
 * @example
 * const uptime = infoNumber(await redis.info('server'), 'uptime_in_seconds')
 */
export function infoNumber(info: string, field: string): number {
  const value = new RegExp(`^${field}:(\\d+)\\r?$`, 'm').exec(info)?.[1]
  if (value === undefined) throw new Error(`INFO sem ${field}`)
  return Number(value)
}
