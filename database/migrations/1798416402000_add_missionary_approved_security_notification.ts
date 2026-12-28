import { BaseSchema } from '@adonisjs/lucid/schema'

const CONSTRAINT = 'chk_security_notifications_event_type'
const PREVIOUS_TYPES = [
  'PASSWORD_CHANGED',
  'EMAIL_CHANGED',
  'DONATION_SETTINGS_UPDATED',
  'PASSWORD_RESET_REQUESTED',
]

/** Inclui o aviso de cadastro aprovado em `security_notifications` (ADR-0048). */
export default class extends BaseSchema {
  protected tableName = 'security_notifications'

  async up() {
    this.replaceConstraint([...PREVIOUS_TYPES, 'MISSIONARY_APPROVED'])
  }

  async down() {
    this.schema.raw(`DELETE FROM ${this.tableName} WHERE event_type = 'MISSIONARY_APPROVED'`)
    this.replaceConstraint(PREVIOUS_TYPES)
  }

  private replaceConstraint(types: string[]) {
    const list = types.map((value) => `'${value}'`).join(', ')
    this.schema.raw(`ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT ${CONSTRAINT} CHECK (event_type IN (${list}))`
    )
  }
}
