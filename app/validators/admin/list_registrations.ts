import { cursor } from '#validators/shared/fields/cursor'
import { limit } from '#validators/shared/fields/limit'
import vine from '@vinejs/vine'

/** Cadastros por cursor (ADR-0033). Por enquanto, só quem espera aprovação. */
export const listRegistrationsValidator = vine.create({
  status: vine.enum(['pending'] as const).optional(),
  cursor: cursor(),
  limit: limit(),
})
