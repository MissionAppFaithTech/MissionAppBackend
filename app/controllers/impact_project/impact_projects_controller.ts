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

/** O usuário do token, se houver um válido; o visitante anônimo é `null`. */
async function viewerOf(auth: HttpContext['auth']) {
  return (await auth.check()) ? auth.getUserOrFail() : null
}

export default class ImpactProjectsController {
  /**
   * Pública (RF 9.3): o visitante anônimo vê o projeto no perfil do
   * missionário. Com token válido, o leitor é identificado para o dono ver o
   * próprio projeto antes da aprovação; sem ele, só perfis públicos.
   */
  async index({ auth, request, serialize }: HttpContext) {
    const filters = await request.validateUsing(listImpactProjectsValidator)
    const viewer = await viewerOf(auth)
    const respond = async () => {
      const page = await new ImpactProjectsService().list(filters, viewer)
      return serializeCursorPage(
        serialize,
        'impactProjects',
        ImpactProjectTransformer.transform(page.items),
        page
      )
    }

    // NOTE: só a leitura anônima é compartilhada em cache (ADR-0045); a logada
    // pode trazer o projeto do próprio dono ainda em aprovação
    return viewer ? respond() : impactProjectsPublicCache.remember({ list: filters }, respond)
  }

  /** Pública, com a mesma regra de visibilidade da listagem. */
  async show({ auth, request, serialize }: HttpContext) {
    const {
      params: { id },
    } = await request.validateUsing(impactProjectIdValidator)

    const viewer = await viewerOf(auth)
    const respond = async () => {
      const project = await new ImpactProjectsService().show(id, viewer)
      return serialize({ impactProject: ImpactProjectTransformer.transform(project) })
    }

    return viewer ? respond() : impactProjectsPublicCache.remember({ show: id }, respond)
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
