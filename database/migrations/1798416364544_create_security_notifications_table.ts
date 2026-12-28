import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import { BaseSchema } from '@adonisjs/lucid/schema'

// NOTE: valores fixos, não o enum: um tipo novo entra em outra migração, com a própria constraint
const EVENT_TYPES = [
  'PASSWORD_CHANGED',
  'EMAIL_CHANGED',
  'DONATION_SETTINGS_UPDATED',
  'PASSWORD_RESET_REQUESTED',
]

export default class extends BaseSchema {
  protected tableName = 'security_notifications'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.comment(
        'Avisos de segurança por e-mail gravados na mesma transação da mudança que os originou e enviados depois por um worker (ADR-0048). Garante que uma queda entre a gravação e o envio não perca o aviso.'
      )
      table
        .uuid('id')
        .primary()
        .comment('Identificador único UUID v7; é o único dado que passa pela fila')

      table
        .string('event_type', 50)
        .notNullable()
        .comment('Tipo do aviso; define o modelo de e-mail usado no envio')
      table
        .text('payload')
        .nullable()
        .comment(
          'Destinatário e dados do e-mail cifrados (kms:v1:...), como eram na hora da mudança. Nunca contém senha, chave Pix ou dados bancários. Null depois do envio ou do cancelamento'
        )

      table
        .enum('status', Object.values(SecurityNotificationStatus))
        .notNullable()
        .defaultTo(SecurityNotificationStatus.PENDING)
        .comment(
          'PENDING aguarda envio; SENT foi aceito pelo provedor; FAILED esgotou as tentativas; CANCELLED venceu ou foi substituído'
        )
      table
        .integer('attempts')
        .notNullable()
        .defaultTo(0)
        .comment('Tentativas de envio já iniciadas; identifica a tentativa atual')

      table
        .timestamp('next_attempt_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('A partir de quando o aviso pode ser enviado')
      table
        .timestamp('reserved_until', { precision: 3, useTz: true })
        .nullable()
        .comment('Fim da reserva do processo que cuida do aviso; null quando está livre')
      table
        .timestamp('expires_at', { precision: 3, useTz: true })
        .nullable()
        .comment(
          'Depois deste horário o aviso não é mais enviado (link temporário); null não vence'
        )
      table
        .timestamp('finished_at', { precision: 3, useTz: true })
        .nullable()
        .comment('Quando foi enviado, cancelado ou dado como falho; null enquanto pendente')

      table
        .timestamp('created_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Data da mudança que originou o aviso; base da retenção de 90 dias')
      table
        .timestamp('updated_at', { precision: 3, useTz: true })
        .notNullable()
        .comment('Última atualização do registro')

      // FK: SET NULL — um aviso pendente ainda é entregue se a conta for excluída
      table
        .uuid('user_id')
        .nullable()
        .comment('Conta a que o aviso se refere; null se a conta foi excluída')

      table
        .foreign('user_id', 'fk_security_notifications_user_id')
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
        .onUpdate('CASCADE')

      table.check('?? >= 0', ['attempts'], 'chk_security_notifications_attempts_non_negative')

      table.index(['user_id'], 'idx_security_notifications_user_id')
      table.index(['created_at'], 'idx_security_notifications_created_at')
    })

    const types = EVENT_TYPES.map((value) => `'${value}'`).join(', ')
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT chk_security_notifications_event_type CHECK (event_type IN (${types}))`
    )
    // O destinatário só existe enquanto ainda pode ser usado
    this.schema.raw(
      `ALTER TABLE ${this.tableName} ADD CONSTRAINT chk_security_notifications_payload_lifetime CHECK ((status IN ('PENDING', 'FAILED')) = (payload IS NOT NULL))`
    )
    // Índice parcial: o despacho consulta só os pendentes, a cada poucos segundos
    this.schema.raw(
      `CREATE INDEX idx_security_notifications_pending ON ${this.tableName} (next_attempt_at, id) WHERE status = 'PENDING'`
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
