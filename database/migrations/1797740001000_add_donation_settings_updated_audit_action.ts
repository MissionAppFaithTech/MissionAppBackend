import { BaseSchema } from '@adonisjs/lucid/schema'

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
]

const UPDATED_ACTIONS = [...PREVIOUS_ACTIONS, 'DONATION_SETTINGS_UPDATED']

/**
 * Inclui `DONATION_SETTINGS_UPDATED` no check constraint de `user_action_audits`
 * para auditar alterações na área de doação (PIX e transferência bancária).
 */
export default class extends BaseSchema {
  protected tableName = 'user_action_audits'

  async up() {
    const list = UPDATED_ACTIONS.map((value) => `'${value}'`).join(', ')
    this.schema.raw(
      `ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS user_action_audits_action_type_check`
    )
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT user_action_audits_action_type_check CHECK (action_type IN (${list}))`
    )
  }

  async down() {
    const list = PREVIOUS_ACTIONS.map((value) => `'${value}'`).join(', ')
    this.schema.raw(`DELETE FROM ${this.tableName} WHERE action_type = 'DONATION_SETTINGS_UPDATED'`)
    this.schema.raw(
      `ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS user_action_audits_action_type_check`
    )
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT user_action_audits_action_type_check CHECK (action_type IN (${list}))`
    )
  }
}
