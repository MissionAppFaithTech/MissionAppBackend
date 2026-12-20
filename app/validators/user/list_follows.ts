import { cursor } from '#validators/shared/fields/cursor'
import { id } from '#validators/shared/fields/id'
import { limit } from '#validators/shared/fields/limit'
import vine from '@vinejs/vine'

/** Lista por cursor (ADR-0033): mais recentes primeiro, até 20 por página. */
export const listFollowsValidator = vine.create({
  params: vine.object({
    id: id(),
  }),
  cursor: cursor(),
  limit: limit(),
})
