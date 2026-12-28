import { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'auth_login_attempts'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Logins em andamento (ADR-0048): reservados antes de conferir a senha e concluídos depois, para que tentativas simultâneas sejam todas contadas e uma troca de senha cancele as que estão no meio.'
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
        .timestamp('expires_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Depois deste horário a reserva não pode mais virar uma sessão')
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
        .foreign('user_id', 'fk_auth_login_attempts_user_id')
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .onUpdate('CASCADE')

      table.index(['created_at'], 'idx_auth_login_attempts_created_at')
    })

    // Índice parcial: uma mudança de identidade cancela só as pendentes da conta
    this.schema.raw(
      `CREATE INDEX idx_auth_login_attempts_user_id_pending ON ${this.tableName} (user_id) WHERE status = 'PENDING'`
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
