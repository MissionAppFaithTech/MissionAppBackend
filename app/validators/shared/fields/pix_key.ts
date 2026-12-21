import { PixKeyType } from '#enums/financial_config/pix_key_type'
import { isValidCnpj, isValidCpf } from '#utils/brazilian_document'
import { text } from '#validators/shared/fields/text'
import vine from '@vinejs/vine'

const PIX_KEY_TYPES = new Set<string>(Object.values(PixKeyType))

/**
 * Formato de cada tipo de chave conforme o DICT do Banco Central: CPF e CNPJ
 * válidos (módulo 11, só com dígitos), e-mail com até 77 caracteres, telefone
 * em E.164 e chave aleatória (EVP) como UUID.
 */
const PIX_KEY_FORMAT: Record<PixKeyType, RegExp> = {
  [PixKeyType.CPF]: /^\d{11}$/,
  [PixKeyType.CNPJ]: /^\d{14}$/,
  [PixKeyType.EMAIL]: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  [PixKeyType.PHONE]: /^\+[1-9]\d{1,14}$/,
  [PixKeyType.RANDOM]: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
}

const PIX_KEY_INVALID: Record<PixKeyType, string> = {
  [PixKeyType.CPF]: 'Informe um CPF válido (11 dígitos) para a chave Pix.',
  [PixKeyType.CNPJ]: 'Informe um CNPJ válido (14 dígitos) para a chave Pix.',
  [PixKeyType.EMAIL]: 'Informe um e-mail válido de até 77 caracteres para a chave Pix.',
  [PixKeyType.PHONE]: 'Informe o telefone da chave Pix no formato +5511912345678.',
  [PixKeyType.RANDOM]: 'Informe a chave aleatória no formato UUID.',
}

function normalizePixKey(type: PixKeyType, value: string): string {
  switch (type) {
    case PixKeyType.CPF:
    case PixKeyType.CNPJ:
      return value.replace(/\D/g, '')
    case PixKeyType.PHONE:
      return value.replace(/[\s()-]/g, '')
    default:
      return value.trim().toLowerCase()
  }
}

function isSemanticallyValid(type: PixKeyType, normalized: string): boolean {
  if (!PIX_KEY_FORMAT[type].test(normalized)) return false
  if (type === PixKeyType.CPF) return isValidCpf(normalized)
  if (type === PixKeyType.CNPJ) return isValidCnpj(normalized)
  if (type === PixKeyType.EMAIL) return normalized.length <= 77
  return true
}

const pixKeyRule = vine.createRule((value, _options, field) => {
  const keyType = (field.parent as Record<string, unknown> | undefined)?.keyType
  if (typeof value !== 'string' || typeof keyType !== 'string' || !PIX_KEY_TYPES.has(keyType)) {
    return
  }

  const type = keyType as PixKeyType
  const normalized = normalizePixKey(type, value)

  if (isSemanticallyValid(type, normalized)) {
    field.mutate(normalized, field)
  } else {
    field.report(PIX_KEY_INVALID[type], 'pixKey', field)
  }
})

/** Chave Pix (ADR-0039: só a chave, sem QR Code), normalizada e validada pelo `keyType`. */
export const pixKey = () => text(1, 140).use(pixKeyRule())
