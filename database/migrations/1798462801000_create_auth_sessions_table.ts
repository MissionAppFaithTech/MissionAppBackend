import { BaseSchema } from '@adonisjs/lucid/schema'

// NOTE: valores fixos, não os enums: um valor novo entra em outra migração
const CHANNELS = ['web']
const REASONS = ['LOGOUT', 'LOGOUT_ALL', 'IDENTITY_CHANGED', 'REFRESH_INCIDENT']

export default class extends BaseSchema {
  protected tableName = 'auth_sessions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Sessões abertas por login (ADR-0049). É a única fonte que diz se uma sessão foi revogada. Não guarda o segredo de renovação, a última atividade nem dados do aparelho.'
      )
      table
        .uuid('id')
        .primary()
        .comment('Identificador único UUID v7 do login; o `fid` do access token')

      table
        .uuid('context_id')
        .notNullable()
        .comment('Identifica a sessão nas telas do site, para um formulário não mudar de conta')
      table.enum('channel', CHANNELS).notNullable().comment('Cliente que recebeu a sessão')
      table
        .binary('proof_hash')
        .notNullable()
        .comment(
          'SHA-256 do resumo da prova guardada no cookie do navegador, 32 bytes; não serve como credencial'
        )
      table
        .string('writer_epoch', 32)
        .notNullable()
        .comment('Época do escritor em que a sessão pode ser renovada')

      table
        .timestamp('started_at', { precision: 0, useTz: true })
        .notNullable()
        .comment('Segundo do login no relógio do banco; nunca muda')
      table
        .timestamp('expires_at', { precision: 0, useTz: true })
        .notNullable()
        .comment('Teto da sessão, 90 dias depois do login; nenhuma renovação passa dele')

      table
        .timestamp('revoked_at', { precision: 3, useTz: true })
        .nullable()
        .comment('Quando a sessão foi encerrada; null enquanto não foi')
      table.enum('revocation_reason', REASONS).nullable().comment('Por que a sessão foi encerrada')

      // FK: CASCADE — a sessão não existe sem a conta
      table.uuid('user_id').notNullable().comment('Titular da sessão')
      // FK: SET NULL — a revogação continua valendo sem o registro do incidente
      table
        .uuid('revocation_event_id')
        .nullable()
        .comment('Incidente que encerrou a sessão; null nas saídas comuns')
      table
        .foreign('user_id', 'fk_auth_sessions_user_id')
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .onUpdate('CASCADE')
      table
        .foreign('revocation_event_id', 'fk_auth_sessions_revocation_event_id')
        .references('id')
        .inTable('auth_revocation_events')
        .onDelete('SET NULL')
        .onUpdate('CASCADE')

      table.unique(['context_id'], { indexName: 'uq_auth_sessions_context_id' })

      table.check('octet_length(??) = 32', ['proof_hash'], 'chk_auth_sessions_proof_hash_length')
      table.check(
        "?? = ?? + interval '7776000 seconds'",
        ['expires_at', 'started_at'],
        'chk_auth_sessions_absolute_limit'
      )
      table.check(
        '(?? IS NULL) = (?? IS NULL)',
        ['revoked_at', 'revocation_reason'],
        'chk_auth_sessions_revocation'
      )

      table.index(['expires_at'], 'idx_auth_sessions_expires_at')
    })

    // Índices parciais: as abertas de uma conta e as que um incidente encerrou
    this.schema.raw(
      `CREATE INDEX idx_auth_sessions_user_id_open ON ${this.tableName} (user_id, id) WHERE revoked_at IS NULL`
    )
    this.schema.raw(
      `CREATE INDEX idx_auth_sessions_revocation_event_id ON ${this.tableName} (revocation_event_id, id) WHERE revocation_event_id IS NOT NULL`
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
