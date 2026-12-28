import { PostLikesService } from '#services/post/post_likes_service'
import { PostsService } from '#services/post/posts_service'
import PostTransformer from '#transformers/post_transformer'
import { serializeCursorPage } from '#utils/cursor_pagination'
import { listPostsValidator } from '#validators/post/list_posts'
import { postIdValidator } from '#validators/post/post_id'
import type { HttpContext } from '@adonisjs/core/http'

export default class ViewerPostsController {
  async index({ auth, request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listPostsValidator)
    const viewer = auth.getUserOrFail()
    const page = await new PostsService().list(filters, viewer)
    const engagement = await new PostLikesService().viewerState(viewer, page.items)

    return serializeCursorPage(
      serialize,
      'posts',
      PostTransformer.transform(page.items, engagement),
      page
    )
  }

  async show({ auth, request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(postIdValidator)
    const viewer = auth.getUserOrFail()
    const post = await new PostsService().show(id, viewer)
    const engagement = await new PostLikesService().viewerState(viewer, [post])

    return serialize({ post: PostTransformer.transform(post, engagement) })
  }
}
