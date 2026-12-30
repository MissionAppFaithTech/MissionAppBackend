import { BaseSchema } from '@adonisjs/lucid/schema'

const TABLE = 'auth_sessions'
const CONSTRAINT = 'auth_sessions_revocation_reason_check'
const PREVIOUS_REASONS = [
  'LOGOUT',
  'LOGOUT_ALL',
  'IDENTITY_CHANGED',
  'REFRESH_INCIDENT',
  'RECOVERY_EXPIRED',
]
const NEW_REASON = 'EPOCH_ENDED'

/** As sessões de uma época encerrada depois de perder os dados do escritor (ADR-0051). */
export default class extends BaseSchema {
  async up() {
    this.replaceReasons([...PREVIOUS_REASONS, NEW_REASON])
  }

  async down() {
    this.schema.raw(`DELETE FROM ${TABLE} WHERE revocation_reason = '${NEW_REASON}'`)
    this.replaceReasons(PREVIOUS_REASONS)
  }

  private replaceReasons(reasons: string[]) {
    const list = reasons.map((reason) => `'${reason}'`).join(', ')
    this.schema.raw(`ALTER TABLE ${TABLE} DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE ${TABLE} ADD CONSTRAINT ${CONSTRAINT} CHECK (revocation_reason IN (${list}))`
    )
  }
}
