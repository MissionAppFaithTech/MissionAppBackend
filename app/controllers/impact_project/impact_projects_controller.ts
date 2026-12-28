import {
  ImpactProjectsService,
  impactProjectsPublicCache,
} from '#services/impact_project/impact_projects_service'
import ImpactProjectTransformer from '#transformers/impact_project_transformer'
import { createImpactProjectValidator } from '#validators/impact_project/create_impact_project'
import { impactProjectIdValidator } from '#validators/impact_project/impact_project_id'
import { listImpactProjectsValidator } from '#validators/impact_project/list_impact_projects'
import { updateImpactProjectValidator } from '#validators/impact_project/update_impact_project'
import { serializeCursorPage } from '#utils/cursor_pagination'
import type { HttpContext } from '@adonisjs/core/http'

export default class ImpactProjectsController {
  /**
   * Pública (RF 9.3): igual para todos e só de perfis públicos, por isso
   * compartilhada em cache (ADR-0045). O dono lê o próprio projeto ainda em
   * aprovação por `ViewerImpactProjectsController`.
   */
  async index({ request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listImpactProjectsValidator)

    return impactProjectsPublicCache.remember({ list: filters }, async () => {
      const page = await new ImpactProjectsService().list(filters)
      return serializeCursorPage(
        serialize,
        'impactProjects',
        ImpactProjectTransformer.transform(page.items),
        page
      )
    })
  }

  /** Pública, com a mesma regra de visibilidade da listagem. */
  async show({ request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(impactProjectIdValidator)

    return impactProjectsPublicCache.remember({ show: id }, async () =>
      serialize({
        impactProject: ImpactProjectTransformer.transform(
          await new ImpactProjectsService().show(id)
        ),
      })
    )
  }

  async store({ auth, request, serialize }: HttpContext) {
    const payload = await request.validateUsing(createImpactProjectValidator)

    const project = await new ImpactProjectsService().create(auth.getUserOrFail(), payload)

    return serialize({
      impactProject: ImpactProjectTransformer.transform(project),
    })
  }

  async update({ auth, request, serialize }: HttpContext) {
    const payload = await request.validateUsing(updateImpactProjectValidator)

    const project = await new ImpactProjectsService().update(
      auth.getUserOrFail(),
      payload.params.id,
      payload
    )

    return serialize({
      impactProject: ImpactProjectTransformer.transform(project),
    })
  }

  async destroy({ auth, request }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(impactProjectIdValidator)

    await new ImpactProjectsService().destroy(auth.getUserOrFail(), id)

    return {
      message: 'Projeto de impacto removido com sucesso',
    }
  }
}
