import { ListFollowsService } from '#services/user/list_follows_service'
import FollowTransformer from '#transformers/follow_transformer'
import { serializeCursorPage } from '#utils/cursor_pagination'
import { listFollowsValidator } from '#validators/user/list_follows'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'

export default class FollowersController {
  @inject()
  async index({ auth, request, response, serialize }: HttpContext, lists: ListFollowsService) {
    response.header('Cache-Control', 'private, no-store')
    const { params, ...filters } = await request.validateUsing(listFollowsValidator)
    const page = await lists.execute(auth.getUserOrFail(), params.id, 'followers', filters)

    return serializeCursorPage(
      serialize,
      page.collection,
      FollowTransformer.transform(page.items),
      page
    )
  }
}
