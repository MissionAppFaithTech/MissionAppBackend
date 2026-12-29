import { BaseSchema } from '@adonisjs/lucid/schema'

const CONSTRAINT = 'auth_sessions_revocation_reason_check'
const PREVIOUS_REASONS = ['LOGOUT', 'LOGOUT_ALL', 'IDENTITY_CHANGED', 'REFRESH_INCIDENT']
const NEW_REASON = 'RECOVERY_EXPIRED'

/** Prende cada sessão à chave do navegador que entrou (ADR-0050). */
export default class extends BaseSchema {
  protected tableName = 'auth_sessions'

  async up() {
    // NOTE: as sessões abertas antes não têm chave e já não renovariam: a época do escritor
    // muda junto. Todos entram de novo.
    this.schema.raw(`DELETE FROM ${this.tableName}`)
    this.schema.alterTable(this.tableName, (table) => {
      table
        .binary('browser_jkt')
        .notNullable()
        .comment(
          'Impressão digital (RFC 7638) da chave que o navegador criou ao entrar, 32 bytes; a chave privada nunca sai dele'
        )
    })
    // NOTE: em SQL porque o `check` do Knex gera um comando inválido ao alterar uma tabela
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT chk_auth_sessions_browser_jkt_length CHECK (octet_length(browser_jkt) = 32)`
    )
    this.replaceReasons([...PREVIOUS_REASONS, NEW_REASON])
  }

  async down() {
    this.schema.raw(`DELETE FROM ${this.tableName} WHERE revocation_reason = '${NEW_REASON}'`)
    this.replaceReasons(PREVIOUS_REASONS)
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('browser_jkt')
    })
  }

  private replaceReasons(reasons: string[]) {
    const list = reasons.map((reason) => `'${reason}'`).join(', ')
    this.schema.raw(`ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT ${CONSTRAINT} CHECK (revocation_reason IN (${list}))`
    )
  }
}
