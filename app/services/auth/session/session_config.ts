import env from '#start/env'

const MIN_KEY_BYTES = 32
const KID = /^[A-Za-z0-9._-]{1,32}$/
const EPOCH = /^[a-z0-9-]{1,32}$/

/** Chaves e identificação dos access tokens. */
export type AccessTokenConfig = {
  keys: ReadonlyMap<string, Uint8Array>
  activeKid: string
  issuer: string
  audience: string
  writerEpoch: string
}

function required(name: string, value: string | undefined): string {
  if (!value?.trim()) throw new Error(`${name} é obrigatória para emitir sessões (ADR-0049).`)
  return value.trim()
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

function parseKey(kid: string, value: unknown): [string, Uint8Array] {
  if (!KID.test(kid)) throw new Error('JWT_KEYS_JSON tem um kid fora do formato.')
  const bytes = Buffer.from(String(value), 'base64url')
  if (!isStrongKey(value, bytes)) {
    throw new Error(`JWT_KEYS_JSON: a chave "${kid}" precisa de 32 bytes aleatórios em base64url.`)
  }
  return [kid, new Uint8Array(bytes)]
}

function parseKeyObject(json: string): object {
  try {
    const parsed: unknown = JSON.parse(json)
    if (parsed instanceof Object && !Array.isArray(parsed)) return parsed
  } catch {
    // NOTE: o erro original traria um trecho das chaves para o log
  }
  throw new Error('JWT_KEYS_JSON deve ser um objeto JSON de kid para chave.')
}

function parseKeys(json: string): Map<string, Uint8Array> {
  const entries = Object.entries(parseKeyObject(json))
  if (new Set(entries.map(([, value]) => value)).size !== entries.length) {
    throw new Error('JWT_KEYS_JSON tem chaves repetidas.')
  }
  return new Map(entries.map(([kid, value]) => parseKey(kid, value)))
}

/**
 * Confere as chaves e a identificação dos access tokens. Uma chave fraca ou ausente
 * impede o uso em vez de virar um token que qualquer um assina.
 *
 * @param source Valores do ambiente.
 * @returns Configuração validada.
 * @throws {Error} Valor ausente, fraco, repetido ou kid ativo desconhecido.
 * @example
 * const config = parseAccessTokenConfig({ keysJson, activeKid, issuer, audience, writerEpoch })
 */
export function parseAccessTokenConfig(source: {
  keysJson?: string
  activeKid?: string
  issuer?: string
  audience?: string
  writerEpoch?: string
}): AccessTokenConfig {
  const keys = parseKeys(required('JWT_KEYS_JSON', source.keysJson))
  const activeKid = required('JWT_ACTIVE_KID', source.activeKid)
  if (!keys.has(activeKid)) throw new Error('JWT_ACTIVE_KID não está em JWT_KEYS_JSON.')
  const writerEpoch = required('REFRESH_WRITER_EPOCH', source.writerEpoch)
  if (!EPOCH.test(writerEpoch)) {
    throw new Error('REFRESH_WRITER_EPOCH aceita até 32 letras minúsculas, números e hífens.')
  }
  return {
    keys,
    activeKid,
    writerEpoch,
    issuer: required('JWT_ISSUER', source.issuer),
    audience: required('JWT_AUDIENCE', source.audience),
  }
}

let current: AccessTokenConfig | undefined

/**
 * Configuração dos access tokens deste processo, lida uma vez.
 *
 * @returns Configuração validada.
 * @example
 * const tokens = new AccessTokenService(accessTokenConfig())
 */
export function accessTokenConfig(): AccessTokenConfig {
  current ??= parseAccessTokenConfig({
    keysJson: env.get('JWT_KEYS_JSON')?.release(),
    activeKid: env.get('JWT_ACTIVE_KID'),
    issuer: env.get('JWT_ISSUER'),
    audience: env.get('JWT_AUDIENCE'),
    writerEpoch: env.get('REFRESH_WRITER_EPOCH'),
  })
  return current
}
