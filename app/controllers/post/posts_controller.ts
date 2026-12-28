import { PostLikesService } from '#services/post/post_likes_service'
import { PostsService, postsPublicCache } from '#services/post/posts_service'
import PostTransformer from '#transformers/post_transformer'
import { createPostValidator } from '#validators/post/create_post'
import { listPostsValidator } from '#validators/post/list_posts'
import { postIdValidator } from '#validators/post/post_id'
import { updatePostValidator } from '#validators/post/update_post'
import { serializeCursorPage } from '#utils/cursor_pagination'
import type { HttpContext } from '@adonisjs/core/http'

export default class PostsController {
  /**
   * Pública (RF 1.4 / RF 24.3): igual para todos, com `isLiked: false` e só de
   * perfis públicos, por isso compartilhada em cache por 30 s (ADR-0045). Quem está
   * logado lê por `ViewerPostsController`.
   */
  async index({ request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listPostsValidator)

    return postsPublicCache.remember({ list: filters }, async () => {
      const page = await new PostsService().list(filters)
      const engagement = await new PostLikesService().viewerState(null, page.items)
      return serializeCursorPage(
        serialize,
        'posts',
        PostTransformer.transform(page.items, engagement),
        page
      )
    })
  }

  /** Pública, com a mesma regra de visibilidade da listagem. */
  async show({ request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(postIdValidator)

    return postsPublicCache.remember({ show: id }, async () => {
      const post = await new PostsService().show(id)
      const engagement = await new PostLikesService().viewerState(null, [post])
      return serialize({ post: PostTransformer.transform(post, engagement) })
    })
  }

  async store({ auth, request, serialize }: HttpContext) {
    const payload = await request.validateUsing(createPostValidator)

    const post = await new PostsService().create(auth.getUserOrFail(), payload)

    return serialize({
      post: PostTransformer.transform(post),
    })
  }

  async update({ auth, request, serialize }: HttpContext) {
    const payload = await request.validateUsing(updatePostValidator)
    const actor = auth.getUserOrFail()

    const post = await new PostsService().update(actor, payload.params.id, payload)
    const engagement = await new PostLikesService().viewerState(actor, [post])

    return serialize({
      post: PostTransformer.transform(post, engagement),
    })
  }

  async destroy({ auth, request }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(postIdValidator)

    await new PostsService().destroy(auth.getUserOrFail(), id)

    return {
      message: 'Postagem removida com sucesso',
    }
  }
}
