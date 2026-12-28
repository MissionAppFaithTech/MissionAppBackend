import { BaseSchema } from '@adonisjs/lucid/schema'

const CONSTRAINT = 'users_membership_status_check'
const PREVIOUS_STATUSES = ['PENDING_EMAIL', 'ACTIVE', 'INACTIVE']
const UPDATED_STATUSES = ['PENDING_EMAIL', 'PENDING_APPROVAL', 'ACTIVE', 'INACTIVE']

const listOf = (values: string[]) => values.map((value) => `'${value}'`).join(', ')

/**
 * Inclui `PENDING_APPROVAL` nos estados da conta e ajusta as contas existentes
 * (ADR-0048): apoiadores e administradores já usam o app, e missionários sem
 * aprovação passam a esperar por ela, com as sessões encerradas.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.replaceConstraint(UPDATED_STATUSES)

    this.schema.raw(`
      UPDATE users SET membership_status = 'PENDING_APPROVAL'
       WHERE role = 'MISSIONARY'
         AND membership_status IN ('PENDING_EMAIL', 'ACTIVE')
         AND NOT EXISTS (
           SELECT 1 FROM missionaries
            WHERE missionaries.user_id = users.id AND missionaries.status = 'APPROVED'
         )`)
    this.schema.raw(`
      UPDATE users SET membership_status = 'ACTIVE', actived_at = COALESCE(actived_at, NOW())
       WHERE membership_status = 'PENDING_EMAIL'`)
    this.schema.raw(`
      UPDATE refresh_tokens SET revoked_at = NOW()
        FROM users
       WHERE users.id = refresh_tokens.user_id
         AND users.membership_status = 'PENDING_APPROVAL'
         AND refresh_tokens.revoked_at IS NULL`)

    this.schema.raw(
      `COMMENT ON COLUMN users.membership_status IS 'Status da conta: PENDING_EMAIL reservado para a verificação de e-mail; PENDING_APPROVAL missionário aguardando aprovação, sem acesso; ACTIVE com acesso; INACTIVE sem acesso'`
    )
  }

  async down() {
    // NOTE: as contas ativadas continuam ativas: não há como saber quais esperavam o e-mail
    this.schema.raw(
      `UPDATE users SET membership_status = 'PENDING_EMAIL' WHERE membership_status = 'PENDING_APPROVAL'`
    )
    this.replaceConstraint(PREVIOUS_STATUSES)
    this.schema.raw(
      `COMMENT ON COLUMN users.membership_status IS 'Status da conta: pendente de verificação de email, ativo, inativo ou suspenso'`
    )
  }

  private replaceConstraint(statuses: string[]) {
    this.schema.raw(`ALTER TABLE users DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`)
    this.schema.raw(
      `ALTER TABLE users ADD CONSTRAINT ${CONSTRAINT} CHECK (membership_status IN (${listOf(statuses)}))`
    )
  }
}
