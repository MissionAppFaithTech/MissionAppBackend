import { PostLikesService } from '#services/post/post_likes_service'
import { PostsService } from '#services/post/posts_service'
import PostTransformer from '#transformers/post_transformer'
import { createPostValidator } from '#validators/post/create_post'
import { listPostsValidator } from '#validators/post/list_posts'
import { postIdValidator } from '#validators/post/post_id'
import { updatePostValidator } from '#validators/post/update_post'
import { serializeCursorPage } from '#utils/cursor_pagination'
import type { HttpContext } from '@adonisjs/core/http'

/** O usuário do token, se houver um válido; o visitante anônimo é `null`. */
async function viewerOf(auth: HttpContext['auth']) {
  return (await auth.check()) ? auth.getUserOrFail() : null
}

export default class PostsController {
  /**
   * Pública (RF 1.4 / RF 24.3): o visitante anônimo lê as postagens no perfil
   * do missionário. Com token válido, o leitor é identificado para o dono ver
   * as próprias postagens antes da aprovação e para `isLiked`; sem ele, só
   * perfis públicos e `isLiked: false`.
   */
  async index({ auth, request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listPostsValidator)
    const viewer = await viewerOf(auth)
    const page = await new PostsService().list(filters, viewer)
    const engagement = await new PostLikesService().viewerState(viewer, page.items)

    return serializeCursorPage(
      serialize,
      'posts',
      PostTransformer.transform(page.items, engagement),
      page
    )
  }

  /** Pública, com a mesma regra de visibilidade da listagem. */
  async show({ auth, request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(postIdValidator)

    const viewer = await viewerOf(auth)
    const post = await new PostsService().show(id, viewer)
    const engagement = await new PostLikesService().viewerState(viewer, [post])

    return serialize({
      post: PostTransformer.transform(post, engagement),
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
