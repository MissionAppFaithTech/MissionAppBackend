import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import PostNotFoundException from '#exceptions/post/post_not_found_exception'
import Like from '#models/like'
import Post from '#models/post'
import type User from '#models/user'
import type { Reader } from '#types/services/auth/session'
import { whereMissionaryVisibleTo } from '#services/missionary/missionary_visibility'
import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import type { LikeState, PostEngagement } from '#types/services/post/post_engagement'
import { settleAll } from '#utils/settle_all'
import { v7 as uuidv7 } from 'uuid'

/**
 * Curtir e descurtir postagens (RF 8.4). A curtida é gravada direto no
 * PostgreSQL de forma idempotente; `posts.likes_count` recebe só um delta
 * atômico no Dragonfly, aplicado depois pelo job de flush (ADR-0044).
 */
export class PostLikesService {
  #counters = new CounterBufferService()

  /**
   * Curte um post visível para `actor`. Repetir não tem efeito nem conta duas vezes.
   *
   * @param actor Usuário autenticado (qualquer papel).
   * @param postId Id do post.
   * @returns Estado da curtida com o contador já incluindo o delta pendente.
   * @throws {PostNotFoundException} Post inexistente ou fora da visibilidade de `actor`.
   */
  async like(actor: User, postId: string): Promise<LikeState> {
    return this.setLiked(actor, await this.findVisiblePost(postId, actor), true)
  }

  /**
   * Descurte um post existente, mesmo se ele saiu da visibilidade de `actor`
   * depois da curtida (autor desativado, perfil não mais público): quem curtiu
   * sempre consegue desfazer. Repetir não tem efeito.
   *
   * @param actor Usuário autenticado.
   * @param postId Id do post.
   * @returns Estado da curtida (`liked: false`).
   * @throws {PostNotFoundException} Post inexistente.
   */
  async unlike(actor: User, postId: string): Promise<LikeState> {
    const post = await Post.find(postId)
    if (!post) {
      throw new PostNotFoundException('Postagem não encontrada')
    }

    return this.setLiked(actor, post, false)
  }

  /**
   * Grava ou remove a curtida e registra o delta só quando a linha mudou, o
   * que mantém a idempotência dos dois sentidos.
   */
  private async setLiked(actor: User, post: Post, liked: boolean): Promise<LikeState> {
    await this.#counters.withCompensatedDeltas(async (record) => {
      await authorizedTransaction(actor, async (trx) => {
        const changed = liked
          ? await trx
              .knexQuery()
              .table('likes')
              .insert({ id: uuidv7(), user_id: actor.id, post_id: post.id, created_at: new Date() })
              .onConflict(['user_id', 'post_id'])
              .ignore()
              .returning('id')
          : await trx
              .knexQuery()
              .from('likes')
              .where('user_id', actor.id)
              .where('post_id', post.id)
              .delete()
              .returning('id')

        if (changed.length > 0) {
          await record([{ target: 'postLikes', id: post.id, delta: liked ? 1 : -1 }], trx)
        }
      })
    })

    return { liked, likesCount: await this.freshLikesCount(post.id) }
  }

  /**
   * Engajamento de uma página de posts para quem está vendo, em uma consulta
   * só a `likes` (sem N+1) e uma leitura dos deltas pendentes.
   *
   * O visitante anônimo não curtiu nada, mas recebe os deltas pendentes do
   * mesmo jeito: o contador público não fica atrás de quem está logado.
   *
   * @param viewer Usuário autenticado; `null` para o visitante anônimo.
   * @param posts Posts da página.
   * @returns Posts curtidos pelo usuário e deltas pendentes de curtidas.
   */
  async viewerState(viewer: Reader | null, posts: Post[]): Promise<PostEngagement> {
    const ids = posts.map((post) => post.id)
    if (ids.length === 0) {
      return { likedPostIds: new Set(), likesOverlay: new Map() }
    }

    const [liked, likesOverlay] = await settleAll([
      viewer ? Like.query().where('userId', viewer.id).whereIn('postId', ids).select('postId') : [],
      this.#counters.pending('postLikes', ids),
    ])

    return { likedPostIds: new Set(liked.map((like) => like.postId)), likesOverlay }
  }

  /**
   * Mesma visibilidade da leitura (`whereMissionaryVisibleTo`): quem não vê o
   * post não o curte.
   */
  private async findVisiblePost(postId: string, actor: User): Promise<Post> {
    const post = await Post.query()
      .where('id', postId)
      .whereHas('missionary', (missionary) => whereMissionaryVisibleTo(missionary, actor))
      .first()

    if (!post) {
      throw new PostNotFoundException('Postagem não encontrada')
    }

    return post
  }

  /**
   * Lê o overlay pendente antes de reler `likes_count` no banco: evita
   * subcontar logo após um clique caso um flush concorra com a leitura.
   */
  private async freshLikesCount(postId: string): Promise<number> {
    const overlay = await this.#counters.pending('postLikes', [postId])
    const row = await Post.query().where('id', postId).select('likesCount').first()

    return withPendingDelta(row?.likesCount ?? 0, overlay, postId)
  }
}
