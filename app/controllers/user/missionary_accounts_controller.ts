import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { MissionarySignupService } from '#services/user/missionary_signup_service'
import UserTransformer from '#transformers/user_transformer'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { missionaryProfilePayload } from '#utils/missionary_profile_payload'
import { missionarySignupValidator } from '#validators/user/missionary_signup'
import type { HttpContext } from '@adonisjs/core/http'

export default class MissionaryAccountsController {
  async store(ctx: HttpContext) {
    const { request, response, serialize } = ctx
    const payload = await request.validateUsing(missionarySignupValidator)

    const { user, missionary } = await new MissionarySignupService().execute(
      payload,
      clientGoneSignal(ctx)
    )

    // NOTE: sem tokens: a conta só entra depois da aprovação (ADR-0048)
    const serialized = await serialize({
      next: 'await_approval',
      user: UserTransformer.transform(user),
      ...missionaryProfilePayload(missionary),
    })

    response.status(201)
    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
