import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * As sessões passam a viver em `auth_sessions` e no escritor (ADR-0049). Nenhuma sessão
 * antiga é convertida: todos entram de novo.
 */
export default class extends BaseSchema {
  protected tableName = 'refresh_tokens'

  async up() {
    this.schema.dropTable(this.tableName)
  }

  /** Recria a tabela vazia, com a forma que as migrações anteriores esperam desfazer. */
  async down() {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('id').primary()

      table.string('token_hash', 64).notNullable()
      table.uuid('family_id').notNullable()
      table.string('device_type', 16).notNullable().defaultTo('web')
      table.string('device_name', 120).nullable()
      table.string('device_id', 64).nullable()
      table.string('device_kind', 16).notNullable().defaultTo('unknown')
      table.string('ip_address', 45).nullable()

      table.timestamp('last_used_at', { precision: 3, useTz: true }).nullable()
      table.timestamp('expires_at', { precision: 3, useTz: true }).notNullable()
      table.timestamp('revoked_at', { precision: 3, useTz: true }).nullable()
      table.timestamp('created_at', { precision: 3, useTz: true }).notNullable()
      table
        .timestamp('updated_at', { precision: 3, useTz: true })
        .notNullable()
        .defaultTo(this.now())

      // FK: CASCADE — tokens são excluídos junto com o usuário proprietário
      table.uuid('user_id').notNullable()
      table
        .foreign('user_id', 'fk_refresh_tokens_user_id')
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .onUpdate('CASCADE')
      // FK: SET NULL — o elo some sem apagar o sucessor
      table.uuid('replaced_by_id').nullable()
      table
        .foreign('replaced_by_id', 'fk_refresh_tokens_replaced_by_id')
        .references('id')
        .inTable('refresh_tokens')
        .onDelete('SET NULL')
        .onUpdate('CASCADE')

      table.unique(['token_hash'], { indexName: 'uq_refresh_tokens_token_hash' })
      table.check("device_type in ('web', 'mobile')", [], 'chk_refresh_tokens_device_type')
      table.check(
        "device_kind in ('desktop', 'mobile', 'tablet', 'unknown')",
        [],
        'chk_refresh_tokens_device_kind'
      )

      table.index(['user_id'], 'idx_refresh_tokens_user_id')
      table.index(['family_id'], 'idx_refresh_tokens_family_id')
    })
    this.schema.raw(
      'CREATE INDEX idx_refresh_tokens_user_id_device_id_active ON refresh_tokens (user_id, device_id) WHERE revoked_at IS NULL AND device_id IS NOT NULL'
    )
  }
}
