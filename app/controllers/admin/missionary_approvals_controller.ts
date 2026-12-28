import MissionaryApprovalPolicy from '#policies/missionary_approval_policy'
import { ApproveMissionaryService } from '#services/missionary/approve_missionary_service'
import { resolveClientIp } from '#utils/client_ip'
import { approveMissionaryValidator } from '#validators/admin/approve_missionary'
import type { HttpContext } from '@adonisjs/core/http'

export default class MissionaryApprovalsController {
  async store({ auth, bouncer, request, response }: HttpContext) {
    // NOTE: antes de procurar o cadastro: quem não é admin não descobre quais ids existem
    await bouncer.with(MissionaryApprovalPolicy).authorize('review')
    const { params } = await request.validateUsing(approveMissionaryValidator)

    await new ApproveMissionaryService().execute(auth.getUserOrFail(), params.id, {
      ipAddress: resolveClientIp(request),
    })

    return response.noContent()
  }
}
