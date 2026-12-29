const MIN_KEY_BYTES = 32
const KID = /^[A-Za-z0-9._-]{1,32}$/

/** Chaves de uma finalidade, escolhidas pelo `kid`. A ativa protege o que é novo. */
export type KeyRing = {
  keys: ReadonlyMap<string, Uint8Array>
  activeKid: string
}

/** Pega chaves curtas, em outro formato ou de preenchimento, como `AAAA...`. */
function isStrongKey(value: unknown, bytes: Buffer): boolean {
  const checks = [
    bytes.toString('base64url') === value,
    bytes.length >= MIN_KEY_BYTES,
    new Set(bytes).size >= MIN_KEY_BYTES / 4,
  ]
  return checks.every(Boolean)
}

function parseObject(name: string, json: string): object {
  try {
    const parsed: unknown = JSON.parse(json)
    if (parsed instanceof Object && !Array.isArray(parsed)) return parsed
  } catch {
    // NOTE: o erro original traria um trecho das chaves para o log
  }
  throw new Error(`${name} deve ser um objeto JSON de kid para chave.`)
}

function parseKey(name: string, kid: string, value: unknown): [string, Uint8Array] {
  if (!KID.test(kid)) throw new Error(`${name} tem um kid fora do formato.`)
  const bytes = Buffer.from(String(value), 'base64url')
  if (!isStrongKey(value, bytes)) {
    throw new Error(`${name}: a chave "${kid}" precisa de 32 bytes aleatórios em base64url.`)
  }
  return [kid, new Uint8Array(bytes)]
}

/**
 * Lê um conjunto de chaves de `<prefixo>_KEYS_JSON` e `<prefixo>_ACTIVE_KID`. Uma chave
 * fraca ou ausente impede o uso em vez de proteger mal.
 *
 * @param prefix Início do nome das variáveis, para a mensagem de erro.
 * @param source Valores do ambiente.
 * @returns As chaves conferidas.
 * @throws {Error} Valor ausente, fraco, repetido ou kid ativo desconhecido.
 * @example
 * const ring = parseKeyRing('JWT', { keysJson, activeKid })
 */
export function parseKeyRing(
  prefix: string,
  { keysJson, activeKid }: { keysJson?: string; activeKid?: string }
): KeyRing {
  const name = `${prefix}_KEYS_JSON`
  const active = activeKid?.trim()
  if (!keysJson?.trim() || !active) {
    throw new Error(`${name} e ${prefix}_ACTIVE_KID são obrigatórias para emitir sessões.`)
  }
  const entries = Object.entries(parseObject(name, keysJson))
  if (new Set(entries.map(([, value]) => value)).size !== entries.length) {
    throw new Error(`${name} tem chaves repetidas.`)
  }
  const keys = new Map(entries.map(([kid, value]) => parseKey(name, kid, value)))
  if (!keys.has(active)) throw new Error(`${prefix}_ACTIVE_KID não está em ${name}.`)
  return { keys, activeKid: active }
}
