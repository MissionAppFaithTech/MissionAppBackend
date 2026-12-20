import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Substitui o índice simples de `following_id` pelos índices compostos
 * `(lado, created_at, id)` usados na paginação por cursor (ADR-0033) e garante
 * que os contadores desnormalizados de `users` partam alinhados com `followers`.
 */
export default class extends BaseSchema {
  protected tableName = 'followers'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['following_id'], 'idx_followers_following_id')

      // "quem eu sigo" e "meus seguidores", ordenados por (created_at, id) DESC
      table.index(['follower_id', 'created_at', 'id'], 'idx_followers_follower_id_created_at_id')
      table.index(['following_id', 'created_at', 'id'], 'idx_followers_following_id_created_at_id')
    })

    this.schema.raw(`
      UPDATE users u SET
        followers_count = (SELECT COUNT(*) FROM followers f WHERE f.following_id = u.id),
        following_count = (SELECT COUNT(*) FROM followers f WHERE f.follower_id = u.id)
    `)
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(
        ['following_id', 'created_at', 'id'],
        'idx_followers_following_id_created_at_id'
      )
      table.dropIndex(
        ['follower_id', 'created_at', 'id'],
        'idx_followers_follower_id_created_at_id'
      )

      table.index(['following_id'], 'idx_followers_following_id')
    })
  }
}
