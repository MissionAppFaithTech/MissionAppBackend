import { BaseSchema } from '@adonisjs/lucid/schema'

// NOTE: valores fixos, não o enum: um motivo novo entra em outra migração
const REASONS = ['REUSED', 'STALE_CONTEXT', 'CONFLICT', 'RECOVERED']

export default class extends BaseSchema {
  protected tableName = 'auth_revocation_events'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Incidentes de renovação de sessão (ADR-0049): cada linha encerrou todas as sessões de uma conta. Serve para concluir a limpeza do escritor depois de uma queda, sem repetir a revogação.'
      )
      table.uuid('id').primary().comment('Identificador único UUID v7')

      table
        .uuid('incident_id')
        .notNullable()
        .comment('Identificador criado na detecção; o mesmo do bloqueio da conta no escritor')
      table
        .enum('reason', REASONS)
        .notNullable()
        .comment(
          'REUSED segredo já usado; STALE_CONTEXT pacote antigo; CONFLICT estado incoerente; RECOVERED bloqueio encontrado depois de uma queda, sem o motivo original'
        )
      table
        .string('writer_epoch', 32)
        .notNullable()
        .comment('Época do escritor em que o incidente aconteceu')

      table
        .timestamp('cleanup_at', { precision: 3, useTz: true })
        .nullable()
        .comment('Quando as sessões saíram do escritor e a conta foi liberada; null se pendente')
      table
        .timestamp('created_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Quando a revogação foi gravada')

      // FK: CASCADE — o registro só serve enquanto a conta existe
      table.uuid('user_id').notNullable().comment('Conta que teve as sessões encerradas')
      table
        .foreign('user_id', 'fk_auth_revocation_events_user_id')
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .onUpdate('CASCADE')

      table.unique(['incident_id'], { indexName: 'uq_auth_revocation_events_incident_id' })

      table.index(['user_id'], 'idx_auth_revocation_events_user_id')
    })

    // Índice parcial: a conciliação consulta só os pendentes, a cada poucos segundos
    this.schema.raw(
      `CREATE INDEX idx_auth_revocation_events_pending ON ${this.tableName} (created_at, id) WHERE cleanup_at IS NULL`
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
