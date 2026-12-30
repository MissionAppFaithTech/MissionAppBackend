import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import MissionaryApprovalPolicy from '#policies/missionary_approval_policy'
import { ApproveMissionaryService } from '#services/missionary/approve_missionary_service'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { approveMissionaryValidator } from '#validators/admin/approve_missionary'
import type { HttpContext } from '@adonisjs/core/http'

export default class MissionaryApprovalsController {
  async store(ctx: HttpContext) {
    const { auth, bouncer, request, response } = ctx
    // NOTE: antes de procurar o cadastro: quem não é admin não descobre quais ids existem
    await bouncer.with(MissionaryApprovalPolicy).authorize('review')
    const { params, missionaryId, currentPassword } = await request.validateUsing(
      approveMissionaryValidator
    )
    if (missionaryId !== params.id) {
      throw new InvalidEncryptedEnvelopeException('A confirmação é de outro cadastro.')
    }

    await new ApproveMissionaryService().execute(
      auth.getUserOrFail(),
      { missionaryId, currentPassword },
      { ipAddress: resolveClientIp(request), signal: clientGoneSignal(ctx) }
    )

    return response.noContent()
  }
}
