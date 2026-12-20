import { BlindIndex } from '#services/shared/crypto/blind_index'
import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
import { BaseSchema } from '@adonisjs/lucid/schema'

const ENCRYPTED_PATTERN = /^(kms:v1:|k:[0-9a-f]{8}:)/

function isEncrypted(value: string | null | undefined): boolean {
  return typeof value === 'string' && ENCRYPTED_PATTERN.test(value)
}

/**
 * Criptografa em repouso os campos PII confidenciais (ADR-0045) usando KMS
 * Envelope Encryption (AES-256-GCM + AAD por linha/coluna) e cria índices cegos
 * HMAC-SHA256 (`email_hash`, `identity_document_hash`) para buscas e unicidade.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.dropUnique(['email'], 'uq_users_email')
      table.dropIndex(['email'], 'idx_users_email')

      table
        .string('email_hash', 64)
        .nullable()
        .comment('Índice cego HMAC-SHA256 do email normalizado para login e unicidade (ADR-0045)')
      table.text('email').notNullable().alter()
      table.text('pending_email').nullable().alter()
      table.text('phone_number').notNullable().alter()
    })

    this.schema.alterTable('missionaries', (table) => {
      table.dropChecks(['chk_missionaries_identity_document_format'])
      table
        .string('identity_document_hash', 64)
        .nullable()
        .comment(
          'Índice cego HMAC-SHA256 de (identity_type, identity_document) para unicidade (ADR-0045)'
        )
      table.text('identity_document').nullable().alter()
    })
    this.schema.raw('DROP INDEX IF EXISTS uq_missionaries_identity')

    this.schema.alterTable('missionary_work_addresses', (table) => {
      table.text('zip').notNullable().alter()
      table.text('district').notNullable().alter()
    })

    this.defer(async (db) => {
      const cipher = getKmsEnvelopeCipher()
      const blindIndex = new BlindIndex()

      const users = await db.from('users').select('id', 'email', 'pending_email', 'phone_number')
      for (const row of users) {
        const plainEmail = isEncrypted(row.email)
          ? await cipher.open('pii', 'user', row.id, 'email', row.email)
          : (row.email as string)
        const encryptedEmail = isEncrypted(row.email)
          ? row.email
          : await cipher.seal('pii', 'user', row.id, 'email', plainEmail)
        const encryptedPending =
          row.pending_email && !isEncrypted(row.pending_email)
            ? await cipher.seal('pii', 'user', row.id, 'pendingEmail', row.pending_email)
            : row.pending_email
        const encryptedPhone = isEncrypted(row.phone_number)
          ? row.phone_number
          : await cipher.seal('pii', 'user', row.id, 'phoneNumber', row.phone_number)

        await db
          .from('users')
          .where('id', row.id)
          .update({
            email: encryptedEmail,
            email_hash: blindIndex.email(plainEmail),
            pending_email: encryptedPending,
            phone_number: encryptedPhone,
          })
      }

      const missionaries = await db
        .from('missionaries')
        .whereNotNull('identity_document')
        .select('id', 'identity_type', 'identity_document')
      for (const row of missionaries) {
        const plainDoc = isEncrypted(row.identity_document)
          ? await cipher.open(
              'pii',
              'missionary',
              row.id,
              'identityDocument',
              row.identity_document
            )
          : (row.identity_document as string)
        const encryptedDoc = isEncrypted(row.identity_document)
          ? row.identity_document
          : await cipher.seal('pii', 'missionary', row.id, 'identityDocument', plainDoc)

        await db
          .from('missionaries')
          .where('id', row.id)
          .update({
            identity_document: encryptedDoc,
            identity_document_hash: blindIndex.identityDocument(row.identity_type, plainDoc),
          })
      }

      const addresses = await db.from('missionary_work_addresses').select('id', 'zip', 'district')
      for (const row of addresses) {
        const encryptedZip = isEncrypted(row.zip)
          ? row.zip
          : await cipher.seal('pii', 'missionary_work_address', row.id, 'zip', row.zip)
        const encryptedDistrict = isEncrypted(row.district)
          ? row.district
          : await cipher.seal('pii', 'missionary_work_address', row.id, 'district', row.district)

        await db.from('missionary_work_addresses').where('id', row.id).update({
          zip: encryptedZip,
          district: encryptedDistrict,
        })
      }

      await db.rawQuery('ALTER TABLE users ALTER COLUMN email_hash SET NOT NULL')
      await db.rawQuery('ALTER TABLE users ADD CONSTRAINT uq_users_email_hash UNIQUE (email_hash)')
      await db.rawQuery(
        'CREATE UNIQUE INDEX uq_missionaries_identity_hash ON missionaries (identity_type, identity_document_hash) WHERE identity_document_hash IS NOT NULL'
      )
    })
  }

  async down() {
    this.defer(async (db) => {
      const cipher = getKmsEnvelopeCipher()

      const users = await db.from('users').select('id', 'email', 'pending_email', 'phone_number')
      for (const row of users) {
        const plainEmail = isEncrypted(row.email)
          ? await cipher.open('pii', 'user', row.id, 'email', row.email)
          : row.email
        const plainPending =
          row.pending_email && isEncrypted(row.pending_email)
            ? await cipher.open('pii', 'user', row.id, 'pendingEmail', row.pending_email)
            : row.pending_email
        const plainPhone = isEncrypted(row.phone_number)
          ? await cipher.open('pii', 'user', row.id, 'phoneNumber', row.phone_number)
          : row.phone_number

        await db.from('users').where('id', row.id).update({
          email: plainEmail,
          pending_email: plainPending,
          phone_number: plainPhone,
        })
      }

      const missionaries = await db
        .from('missionaries')
        .whereNotNull('identity_document')
        .select('id', 'identity_document')
      for (const row of missionaries) {
        if (!isEncrypted(row.identity_document)) continue
        const plainDoc = await cipher.open(
          'pii',
          'missionary',
          row.id,
          'identityDocument',
          row.identity_document
        )
        await db.from('missionaries').where('id', row.id).update({ identity_document: plainDoc })
      }

      const addresses = await db.from('missionary_work_addresses').select('id', 'zip', 'district')
      for (const row of addresses) {
        const plainZip = isEncrypted(row.zip)
          ? await cipher.open('pii', 'missionary_work_address', row.id, 'zip', row.zip)
          : row.zip
        const plainDistrict = isEncrypted(row.district)
          ? await cipher.open('pii', 'missionary_work_address', row.id, 'district', row.district)
          : row.district
        await db
          .from('missionary_work_addresses')
          .where('id', row.id)
          .update({ zip: plainZip, district: plainDistrict })
      }

      await db.rawQuery('DROP INDEX IF EXISTS uq_missionaries_identity_hash')
      await db.rawQuery(
        'ALTER TABLE missionary_work_addresses ALTER COLUMN zip TYPE varchar(255), ALTER COLUMN district TYPE varchar(255)'
      )
      await db.rawQuery(
        'ALTER TABLE missionaries DROP COLUMN IF EXISTS identity_document_hash, ALTER COLUMN identity_document TYPE varchar(255)'
      )
      await db.rawQuery(`
        ALTER TABLE missionaries ADD CONSTRAINT chk_missionaries_identity_document_format
        CHECK (identity_document IS NULL OR (identity_type = 'CPF' AND identity_document ~ '^[0-9]{11}$') OR (identity_type = 'PASSPORT' AND identity_document ~ '^[A-Z0-9]+$'))
      `)
      await db.rawQuery(
        'CREATE UNIQUE INDEX uq_missionaries_identity ON missionaries (identity_type, identity_document) WHERE identity_document IS NOT NULL'
      )

      await db.rawQuery('ALTER TABLE users DROP CONSTRAINT IF EXISTS uq_users_email_hash')
      await db.rawQuery(
        'ALTER TABLE users DROP COLUMN IF EXISTS email_hash, ALTER COLUMN email TYPE varchar(255), ALTER COLUMN pending_email TYPE varchar(255), ALTER COLUMN phone_number TYPE varchar(255)'
      )
      await db.rawQuery('ALTER TABLE users ADD CONSTRAINT uq_users_email UNIQUE (email)')
      await db.rawQuery('CREATE INDEX idx_users_email ON users (email)')
    })
  }
}
