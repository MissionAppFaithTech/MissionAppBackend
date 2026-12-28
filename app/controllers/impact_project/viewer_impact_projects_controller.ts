import { ImpactProjectsService } from '#services/impact_project/impact_projects_service'
import ImpactProjectTransformer from '#transformers/impact_project_transformer'
import { serializeCursorPage } from '#utils/cursor_pagination'
import { impactProjectIdValidator } from '#validators/impact_project/impact_project_id'
import { listImpactProjectsValidator } from '#validators/impact_project/list_impact_projects'
import type { HttpContext } from '@adonisjs/core/http'

export default class ViewerImpactProjectsController {
  async index({ auth, request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listImpactProjectsValidator)
    const page = await new ImpactProjectsService().list(filters, auth.getUserOrFail())

    return serializeCursorPage(
      serialize,
      'impactProjects',
      ImpactProjectTransformer.transform(page.items),
      page
    )
  }

  async show({ auth, request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(impactProjectIdValidator)
    const project = await new ImpactProjectsService().show(id, auth.getUserOrFail())

    return serialize({ impactProject: ImpactProjectTransformer.transform(project) })
  }
}
