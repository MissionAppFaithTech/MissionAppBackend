import { BaseSchema } from '@adonisjs/lucid/schema'

const CONSTRAINT = 'user_action_audits_action_type_check'
const PREVIOUS_ACTIONS = [
  'MEMBERSHIP_APPROVED',
  'MEMBERSHIP_REJECTED',
  'ACCOUNT_ACTIVATED',
  'ACCOUNT_INACTIVATED',
  'ACCOUNT_DELETED',
  'ROLE_CHANGED',
  'DIRECTOR_BOARD_CREATED',
  'DIRECTOR_BOARD_DELETED',
  'ADMIN_ROLE_TRANSFERRED',
  'DONATION_SETTINGS_UPDATED',
]

/** Inclui `ADMIN_CREATED`, gravado por `node ace admin:create` (ADR-0048). */
export default class extends BaseSchema {
  protected tableName = 'user_action_audits'

  async up() {
    this.replaceConstraint([...PREVIOUS_ACTIONS, 'ADMIN_CREATED'])
  }

  async down() {
    this.schema.raw(`DELETE FROM ${this.tableName} WHERE action_type = 'ADMIN_CREATED'`)
    this.replaceConstraint(PREVIOUS_ACTIONS)
  }

  private replaceConstraint(actions: string[]) {
    const list = actions.map((value) => `'${value}'`).join(', ')
    this.schema.raw(`ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT ${CONSTRAINT} CHECK (action_type IN (${list}))`
    )
  }
}
