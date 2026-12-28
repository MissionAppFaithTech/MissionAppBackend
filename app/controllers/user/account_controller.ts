import UserRegistered from '#events/user/user_registered'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { CloseAccountService } from '#services/user/close_account_service'
import { SupporterSignupService } from '#services/user/supporter_signup_service'
import UserTransformer from '#transformers/user_transformer'
import { browserBindingOrFail } from '#utils/browser_binding'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { closeAccountValidator } from '#validators/user/close_account'
import { signupValidator } from '#validators/user/signup'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccountController {
  async store(ctx: HttpContext) {
    const { request, response, serialize } = ctx
    response.header('Cache-Control', 'private, no-store')
    const payload = await request.validateUsing(signupValidator)
    // NOTE: sem o vínculo responde 400 antes de criar a conta; depois disso a nova
    // tentativa falharia com "e-mail já em uso".
    const binding = browserBindingOrFail(request)

    const { user, issued } = await new SupporterSignupService().execute(payload, {
      binding,
      signal: clientGoneSignal(ctx),
    })
    await UserRegistered.dispatch(user.id, user.fullName, user.email, user.role)

    const serialized = await serialize({ ...issued, user: UserTransformer.transform(user) })
    response.status(201)
    return sanitizeConfidentialResponse(ctx, serialized)
  }

  async destroy(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(closeAccountValidator)

    const closure = await new CloseAccountService().execute(auth.getUserOrFail(), payload, {
      ipAddress: resolveClientIp(request),
      signal: clientGoneSignal(ctx),
    })

    return serialize({ closure })
  }
}
