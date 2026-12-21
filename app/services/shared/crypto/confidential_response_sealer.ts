import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import { isAuthenticatedBffRequest } from '#utils/client_ip'
import type { HttpContext } from '@adonisjs/core/http'
import type { JWK } from 'jose'

export type ResponseSealSpec = {
  purpose: string
  data: Record<string, unknown>
}

type SerializedEnvelope = {
  data: Record<string, unknown>
  [key: string]: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseClientPublicKey(headerValue: string): JWK {
  try {
    const decoded = Buffer.from(headerValue.trim(), 'base64url').toString('utf8')
    const parsed = JSON.parse(decoded) as JWK
    if (!isRecord(parsed)) {
      throw new Error('JWK inválido')
    }
    return parsed
  } catch {
    throw new InvalidEncryptedEnvelopeException('Header x-client-encryption-key inválido.')
  }
}

function redactUser(user: unknown): unknown {
  if (!isRecord(user)) return user
  return {
    ...user,
    email: null,
    phoneNumber: null,
    birthDate: null,
  }
}

function redactMissionary(missionary: unknown): unknown {
  if (!isRecord(missionary)) return missionary
  return {
    ...missionary,
    identityDocument: null,
  }
}

function redactWorkAddress(workAddress: unknown): unknown {
  if (!isRecord(workAddress)) return workAddress
  return {
    ...workAddress,
    zip: null,
    district: null,
  }
}

function redactDonationSettings(settings: unknown): unknown {
  if (!isRecord(settings)) return settings
  const pix = isRecord(settings.pix) ? { ...settings.pix, key: null } : settings.pix
  const bankTransfer = isRecord(settings.bankTransfer)
    ? {
        ...settings.bankTransfer,
        agency: null,
        accountNumber: null,
        holderName: null,
        holderDocument: null,
      }
    : settings.bankTransfer

  return {
    ...settings,
    pix,
    bankTransfer,
  }
}

export function isWebBffRequest(ctx: HttpContext): boolean {
  return (
    ctx.request.header('x-client-type')?.toLowerCase() === 'web' ||
    isAuthenticatedBffRequest(ctx.request)
  )
}

/**
 * Seam único de sanitização e selagem de respostas (ADR-0046 — Zero-Trust BFF).
 *
 * - Para tráfego oriundo do BFF web (`x-client-type: web`) ou quando o browser
 *   envia `x-client-encryption-key`, redige toda PII confidencial (`email`,
 *   `phoneNumber`, `birthDate`, `identityDocument`, `zip`, `district`, chave PIX
 *   e dados bancários privados do titular) antes que o payload passe pelo Next.js.
 * - Quando `x-client-encryption-key` está presente e `seal` é informado, sela os
 *   campos confidenciais em `data.encryptedPii` (JWE `RSA-OAEP-256` + `A256GCM`),
 *   decifrável apenas pela chave efêmera na RAM do browser.
 * - Clientes diretos via TLS (mobile, CLI, Bruno) sem `x-client-type: web` e sem
 *   `x-client-encryption-key` mantêm o payload original.
 */
export async function sanitizeConfidentialResponse<T>(
  ctx: HttpContext,
  serialized: T,
  seal?: ResponseSealSpec
): Promise<T> {
  const clientKeyHeader = ctx.request.header('x-client-encryption-key')
  if (!isWebBffRequest(ctx) && !clientKeyHeader) {
    return serialized
  }

  ctx.response.header('Cache-Control', 'no-store, private')

  if (!isRecord(serialized) || !isRecord(serialized.data)) {
    return serialized
  }

  const envelope = serialized as unknown as SerializedEnvelope
  const sanitizedData: Record<string, unknown> = { ...envelope.data }

  if ('user' in sanitizedData) {
    sanitizedData.user = redactUser(sanitizedData.user)
  }
  if ('missionary' in sanitizedData) {
    sanitizedData.missionary = redactMissionary(sanitizedData.missionary)
  }
  if ('workAddress' in sanitizedData) {
    sanitizedData.workAddress = redactWorkAddress(sanitizedData.workAddress)
  }
  if ('donationSettings' in sanitizedData) {
    sanitizedData.donationSettings = redactDonationSettings(sanitizedData.donationSettings)
  }

  if (clientKeyHeader && seal) {
    const clientPublicJwk = parseClientPublicKey(clientKeyHeader)
    sanitizedData.encryptedPii = await getSecurityEnvelopeService().sealForClient(
      clientPublicJwk,
      seal.data,
      seal.purpose
    )
  }

  return {
    ...envelope,
    data: sanitizedData,
  } as T
}
