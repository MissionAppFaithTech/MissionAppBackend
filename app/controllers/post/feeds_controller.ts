import { FeedService } from '#services/post/feed_service'
import { PostLikesService } from '#services/post/post_likes_service'
import PostTransformer from '#transformers/post_transformer'
import { serializeCursorPage } from '#utils/cursor_pagination'
import { listFeedValidator } from '#validators/post/list_feed'
import type { HttpContext } from '@adonisjs/core/http'

export default class FeedsController {
  async index({ auth, request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listFeedValidator)
    const actor = auth.getUserOrFail()
    const page = await new FeedService().list(actor, filters)
    const engagement = await new PostLikesService().viewerState(actor, page.items)

    return serializeCursorPage(
      serialize,
      'posts',
      PostTransformer.transform(page.items, engagement),
      page
    )
  }
}
