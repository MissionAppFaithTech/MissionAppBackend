import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'auth_reauth_attempts'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Confirmações da senha atual (ADR-0048) em Pix, senha, e-mail e encerramento da conta. A contagem é por conta e sobrevive ao desfazer da operação que pediu a senha.'
      )
      table.uuid('id').primary().comment('Identificador único UUID v7')

      table
        .enum('status', Object.values(CredentialAttemptStatus))
        .notNullable()
        .defaultTo(CredentialAttemptStatus.PENDING)
        .comment(
          'PENDING em conferência; SUCCEEDED senha certa; FAILED senha errada; CANCELLED sem resultado, não conta'
        )

      table
        .timestamp('finished_at', { precision: 3, useTz: true })
        .nullable()
        .comment('Quando a conferência terminou; null enquanto pendente')
      table
        .timestamp('created_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Quando a conferência foi reservada')

      // FK: CASCADE — o registro só serve para proteger a conta enquanto ela existe
      table.uuid('user_id').notNullable().comment('Conta cuja senha está em conferência')
      table
        .foreign('user_id', 'fk_auth_reauth_attempts_user_id')
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .onUpdate('CASCADE')

      table.index(['created_at'], 'idx_auth_reauth_attempts_created_at')
      table.index(['user_id', 'created_at'], 'idx_auth_reauth_attempts_user_id_created_at')
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
