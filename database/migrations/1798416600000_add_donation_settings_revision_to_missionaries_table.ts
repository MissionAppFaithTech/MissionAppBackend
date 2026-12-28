import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'missionaries'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .integer('donation_settings_revision')
        .notNullable()
        .defaultTo(0)
        .comment(
          'Versão da área de doação (mensagem, Pix e transferência); sobe a cada mudança. Quem salva informa a versão que viu, para não sobrescrever outra tela (ADR-0048)'
        )
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('donation_settings_revision')
    })
  }
}
