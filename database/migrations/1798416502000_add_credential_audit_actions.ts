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
  'ADMIN_CREATED',
]
const NEW_ACTIONS = ['PASSWORD_CHANGED', 'PASSWORD_RESET', 'EMAIL_CHANGED']

const listOf = (values: string[]) => values.map((value) => `'${value}'`).join(', ')

/** Inclui na auditoria a troca e a redefinição de senha e a troca de e-mail (ADR-0048). */
export default class extends BaseSchema {
  protected tableName = 'user_action_audits'

  async up() {
    this.replaceConstraint([...PREVIOUS_ACTIONS, ...NEW_ACTIONS])
  }

  async down() {
    this.schema.raw(`DELETE FROM ${this.tableName} WHERE action_type IN (${listOf(NEW_ACTIONS)})`)
    this.replaceConstraint(PREVIOUS_ACTIONS)
  }

  private replaceConstraint(actions: string[]) {
    this.schema.raw(`ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT ${CONSTRAINT} CHECK (action_type IN (${listOf(actions)}))`
    )
  }
}
