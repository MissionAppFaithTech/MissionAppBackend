import { BlindIndex } from '#services/shared/crypto/blind_index'
import db from '@adonisjs/lucid/services/db'
import vine from '@vinejs/vine'

const uniqueEmailHashRule = vine.createRule(async (value, _options, field) => {
  if (typeof value !== 'string') return

  const existing = await db
    .from('users')
    .select('id')
    .where('email_hash', new BlindIndex().email(value))
    .first()

  if (existing) {
    field.report('Este e-mail já está em uso.', 'database.unique', field)
  }
})

export const email = () =>
  vine.string().trim().email().normalizeEmail({ gmail_remove_dots: false }).maxLength(254)

/** E-mail único verificado pelo índice cego `users.email_hash` (ADR-0045). */
export const uniqueEmail = () => email().use(uniqueEmailHashRule())
