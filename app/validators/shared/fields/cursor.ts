import { CURSOR_MAX_LENGTH } from '#constants/pagination'
import InvalidCursorException from '#exceptions/shared/invalid_cursor_exception'
import vine from '@vinejs/vine'

export const cursor = () =>
  vine
    .string()
    .parse((value) => {
      // NOTE: o Vine converte strings vazias em null, o que reiniciaria a paginação.
      if (typeof value === 'string' && !value.trim()) throw new InvalidCursorException()
      return value
    })
    .trim()
    .maxLength(CURSOR_MAX_LENGTH)
    .optional()
