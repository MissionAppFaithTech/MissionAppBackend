import env from '#start/env'
import { parseKeyRing } from '#utils/key_ring'
import type { KeyRing } from '#utils/key_ring'

const AES_256_KEY_BYTES = 32
const EPOCH = /^[a-z0-9-]{1,32}$/

/** Chaves e identificação dos access tokens. */
export type AccessTokenConfig = KeyRing & {
  issuer: string
  audience: string
  writerEpoch: string
}

function required(name: string, value: string | undefined): string {
  if (!value?.trim()) throw new Error(`${name} é obrigatória para emitir sessões (ADR-0049).`)
  return value.trim()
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
  const ring = parseKeyRing('JWT', source)
  const writerEpoch = required('REFRESH_WRITER_EPOCH', source.writerEpoch)
  if (!EPOCH.test(writerEpoch)) {
    throw new Error('REFRESH_WRITER_EPOCH aceita até 32 letras minúsculas, números e hífens.')
  }
  return {
    ...ring,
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

let recovery: KeyRing | undefined

/**
 * Chaves das cópias cifradas de renovação (ADR-0050) deste processo, lidas uma vez.
 *
 * @returns Chaves conferidas.
 * @throws {Error} Chave ausente, fraca ou repetida.
 * @example
 * const capsules = new RefreshCapsuleService(refreshRecoveryKeys())
 */
export function refreshRecoveryKeys(): KeyRing {
  if (recovery) return recovery

  const ring = parseKeyRing('REFRESH_RECOVERY', {
    keysJson: env.get('REFRESH_RECOVERY_KEYS_JSON')?.release(),
    activeKid: env.get('REFRESH_RECOVERY_ACTIVE_KID'),
  })
  if ([...ring.keys.values()].some((key) => key.length !== AES_256_KEY_BYTES)) {
    throw new Error('REFRESH_RECOVERY_KEYS_JSON só aceita chaves de 32 bytes.')
  }
  recovery = ring
  return recovery
}
