import { createHash } from 'node:crypto'

const HEX = /^(?:[0-9a-f]{2}){16,}$/i
const BASE64URL = /^[A-Za-z0-9_-]{22,}$/

/** Todas as formas de ler o mesmo texto como chave: a repetição pode estar escrita de outro jeito. */
function readingsOf(value: string): string[] {
  const readings = [Buffer.from(value)]
  if (HEX.test(value)) readings.push(Buffer.from(value, 'hex'))
  if (BASE64URL.test(value)) readings.push(Buffer.from(value, 'base64url'))
  return readings.map((bytes) => createHash('sha256').update(bytes).digest('hex'))
}

/**
 * Impede que uma chave sirva a duas finalidades: quem a obtivesse por uma teria a outra.
 *
 * @param keys Valor de cada chave pelo nome dela; as ausentes são ignoradas.
 * @throws {Error} Duas chaves iguais. Diz os nomes, nunca os valores.
 * @example
 * assertDistinctKeys({ APP_KEY: appKey, REFRESH_ROUTING_KEY: routingKey })
 */
export function assertDistinctKeys(keys: Record<string, string | undefined>): void {
  const owners = new Map<string, string>()
  for (const [name, value] of Object.entries(keys)) {
    if (!value) continue
    for (const reading of readingsOf(value)) {
      const owner = owners.get(reading)
      if (owner && owner !== name) throw new Error(`${owner} e ${name} não podem ser iguais.`)
      owners.set(reading, name)
    }
  }
}
