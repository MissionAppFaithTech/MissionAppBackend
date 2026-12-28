import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { ChangeEmailService } from '#services/user/change_email_service'
import UserTransformer from '#transformers/user_transformer'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { changeEmailValidator } from '#validators/user/change_email'
import { REAUTH_REQUIRED } from '#constants/auth_session'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccountEmailController {
  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(changeEmailValidator)
    const updatedUser = await new ChangeEmailService().execute(user, payload, {
      ipAddress: resolveClientIp(request),
      signal: clientGoneSignal(ctx),
    })

    const serialized = await serialize({
      user: UserTransformer.transform(updatedUser),
      ...REAUTH_REQUIRED,
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
