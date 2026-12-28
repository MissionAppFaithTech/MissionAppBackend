import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'security_envelope_uses'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Formulários cifrados já recebidos (ADR-0046 e ADR-0048): a chave primária garante que cada um seja usado uma vez só, mesmo entre réplicas. Não guarda o conteúdo nem quem enviou.'
      )
      table
        .string('jti_hash', 64)
        .primary()
        .comment('SHA-256 (hex) da finalidade e do identificador do formulário')
      table
        .timestamp('expires_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Depois deste horário o formulário já é recusado pelo prazo, e a linha pode sair')

      table.index(['expires_at'], 'idx_security_envelope_uses_expires_at')
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
