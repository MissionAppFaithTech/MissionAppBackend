import { LoginService } from '#services/auth/login_service'
import { LogoutService } from '#services/auth/logout_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import UserTransformer from '#transformers/user_transformer'
import { browserBindingOrFail, sessionProofOrFail } from '#utils/browser_binding'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { loginValidator } from '#validators/user/login'
import { logoutValidator } from '#validators/user/logout'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccessTokensController {
  async store(ctx: HttpContext) {
    const { request, response, serialize } = ctx
    response.header('Cache-Control', 'private, no-store')
    const { login, password } = await request.validateUsing(loginValidator)
    // NOTE: sem o vínculo responde 400 antes de conferir a senha, que conta a
    // tentativa (bloqueio da conta) e grava auditoria.
    const binding = browserBindingOrFail(request)

    const { user, issued } = await new LoginService().execute({
      login,
      password,
      binding,
      signal: clientGoneSignal(ctx),
    })

    await user.load('profilePicture')

    const serialized = await serialize({ ...issued, user: UserTransformer.transform(user) })
    return sanitizeConfidentialResponse(ctx, serialized)
  }

  async destroy({ request, response }: HttpContext) {
    const { fid } = await request.validateUsing(logoutValidator)

    await new LogoutService().execute({ familyId: fid, ...sessionProofOrFail(request) })

    return response.noContent()
  }
}
