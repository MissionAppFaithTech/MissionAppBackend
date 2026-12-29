import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const SECRET_BYTES = 32
const CANONICAL_SECRET = /^[A-Za-z0-9_-]{43}$/

const sha256 = (value: string | Buffer) => createHash('sha256').update(value)

/** Bytes de um segredo de 32 bytes em base64url canônico, ou `null` fora do formato. */
function secretBytes(value: string): Buffer | null {
  if (!CANONICAL_SECRET.test(value)) return null
  const bytes = Buffer.from(value, 'base64url')
  // NOTE: o último caractere tem bits sem uso: sem isto, dois textos dariam os mesmos bytes
  return bytes.toString('base64url') === value ? bytes : null
}

/**
 * Novo segredo de renovação: 256 bits aleatórios, sem prefixo, data ou
 * identificador (ADR-0049).
 *
 * @returns 43 caracteres base64url.
 * @example
 * const refreshToken = newRefreshSecret()
 */
export function newRefreshSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url')
}

/**
 * Resumo de um segredo de renovação; é só ele que o escritor guarda.
 *
 * @param secret Segredo recebido.
 * @returns SHA-256 em hexadecimal, ou `null` se não tem o formato canônico.
 * @example
 * const digest = refreshDigest(refreshToken)
 */
export function refreshDigest(secret: string): string | null {
  return secretBytes(secret) ? sha256(secret).digest('hex') : null
}

/**
 * Vínculo da sessão com o navegador. O site envia o SHA-256 da prova que está no
 * cookie; aqui se guarda e compara só o SHA-256 desse resumo, então o valor do
 * banco, do escritor ou do JWT não serve como credencial.
 *
 * @param proofDigest Resumo da prova, em base64url.
 * @returns 32 bytes do vínculo, ou `null` fora do formato.
 * @example
 * const binding = browserBinding(ctx.request.header('x-missionapp-browser-binding') ?? '')
 */
export function browserBinding(proofDigest: string): Buffer | null {
  const bytes = secretBytes(proofDigest)
  return bytes && sha256(bytes).digest()
}

/**
 * Impressão digital da chave do navegador (RFC 7638).
 *
 * @param thumbprint Valor em base64url.
 * @returns Os 32 bytes, ou `null` fora do formato canônico.
 * @example
 * const browserKey = keyThumbprint(request.header(BROWSER_KEY_HEADER) ?? '')
 */
export function keyThumbprint(thumbprint: string): Buffer | null {
  return secretBytes(thumbprint)
}

/**
 * Compara dois resumos sem revelar pelo tempo onde diferem.
 *
 * @param a Um dos valores; ausente nunca é igual.
 * @param b O outro valor.
 * @returns `true` só com os mesmos bytes.
 * @example
 * if (!equalBytes(row?.proof_hash, binding)) throw new SessionEndedException()
 */
export function equalBytes(a: Buffer | undefined, b: Buffer): boolean {
  return a !== undefined && a.length === b.length && timingSafeEqual(a, b)
}
