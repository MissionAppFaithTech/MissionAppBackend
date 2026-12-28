import MissionaryApprovalPolicy from '#policies/missionary_approval_policy'
import { ListPendingMissionariesService } from '#services/missionary/list_pending_missionaries_service'
import PendingMissionaryTransformer from '#transformers/pending_missionary_transformer'
import { serializeCursorPage } from '#utils/cursor_pagination'
import { listRegistrationsValidator } from '#validators/admin/list_registrations'
import type { HttpContext } from '@adonisjs/core/http'

export default class MissionaryRegistrationsController {
  async index({ bouncer, request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    await bouncer.with(MissionaryApprovalPolicy).authorize('review')
    const filters = await request.validateUsing(listRegistrationsValidator)
    const page = await new ListPendingMissionariesService().execute(filters)

    return serializeCursorPage(
      serialize,
      'missionaries',
      PendingMissionaryTransformer.transform(page.items),
      page
    )
  }
}
