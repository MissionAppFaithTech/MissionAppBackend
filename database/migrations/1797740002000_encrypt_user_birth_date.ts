import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
import { BaseSchema } from '@adonisjs/lucid/schema'

function normalizeBirthDate(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10)
  }
  const text = String(value).trim()
  if (!text) return null
  return text.slice(0, 10)
}

/**
 * Converte `users.birth_date` de `date` para `text` e cifra valores existentes
 * em repouso via KMS Envelope Encryption (ADR-0045). Reversível em `down()`.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.defer(async (db) => {
      const cipher = getKmsEnvelopeCipher()
      const rows = (await db
        .from('users')
        .select('id', 'birth_date')
        .whereNotNull('birth_date')) as Array<{ id: string; birth_date: unknown }>

      await db.rawQuery(
        `ALTER TABLE "users" ALTER COLUMN "birth_date" TYPE text USING to_char("birth_date", 'YYYY-MM-DD')`
      )

      for (const row of rows) {
        const isoDate = normalizeBirthDate(row.birth_date)
        if (!isoDate) continue
        const encrypted = await cipher.seal('pii', 'user', row.id, 'birthDate', isoDate)
        await db.from('users').where('id', row.id).update({ birth_date: encrypted })
      }
    })
  }

  async down() {
    this.defer(async (db) => {
      const cipher = getKmsEnvelopeCipher()
      const rows = (await db
        .from('users')
        .select('id', 'birth_date')
        .whereNotNull('birth_date')) as Array<{ id: string; birth_date: string | null }>

      for (const row of rows) {
        if (!row.birth_date) continue
        const decrypted = await cipher.open('pii', 'user', row.id, 'birthDate', row.birth_date)
        await db.from('users').where('id', row.id).update({ birth_date: decrypted })
      }

      await db.rawQuery(
        `ALTER TABLE "users" ALTER COLUMN "birth_date" TYPE date USING NULLIF("birth_date", '')::date`
      )
    })
  }
}
