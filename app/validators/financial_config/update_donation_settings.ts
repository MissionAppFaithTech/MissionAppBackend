import { BankAccountType } from '#enums/financial_config/bank_account_type'
import { PixKeyType } from '#enums/financial_config/pix_key_type'
import { isValidCpfOrCnpj } from '#utils/brazilian_document'
import { pixKey } from '#validators/shared/fields/pix_key'
import { text } from '#validators/shared/fields/text'
import vine from '@vinejs/vine'

/**
 * CPF (11 dígitos) ou CNPJ (14) válido (módulo 11) do titular, salvo só com dígitos.
 */
const holderDocumentRule = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string') return

  const digits = value.replace(/\D/g, '')
  if (isValidCpfOrCnpj(digits)) {
    field.mutate(digits, field)
  } else {
    field.report(
      'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido para o titular.',
      'holderDocument',
      field
    )
  }
})

// NOTE: `null` limpa o método (volta a pendente); objeto substitui o método
// inteiro, por isso todos os campos de cada método são obrigatórios.
// `currentPassword` é exigida no service quando o titular altera `pix` ou `bankTransfer`.
export const updateDonationSettingsValidator = vine.create({
  // Versão que a tela carregou; divergente da atual, responde 409 (ADR-0048)
  revision: vine.number().withoutDecimals().min(0),
  currentPassword: vine.string().optional(),
  donationMessage: vine.string().trim().maxLength(500).nullable().optional(),
  pix: vine
    .object({
      keyType: vine.enum(Object.values(PixKeyType)),
      key: pixKey(),
    })
    .nullable()
    .optional(),
  bankTransfer: vine
    .object({
      bankName: text(1, 120),
      bankNumber: vine
        .string()
        .trim()
        .regex(/^\d{3}$/),
      agency: vine
        .string()
        .trim()
        .regex(/^\d{1,5}(-[\dxX])?$/),
      accountNumber: vine
        .string()
        .trim()
        .regex(/^\d{1,20}-?[\dxX]$/),
      accountType: vine.enum(Object.values(BankAccountType)),
      holderName: text(2, 255),
      // NOTE: trim() antes de minLength/maxLength para aceitar CNPJ formatado com espaços nas bordas
      holderDocument: vine.string().trim().minLength(11).maxLength(18).use(holderDocumentRule()),
    })
    .nullable()
    .optional(),
})
