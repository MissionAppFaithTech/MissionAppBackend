import { ChangePasswordService } from '#services/user/change_password_service'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { changePasswordValidator } from '#validators/user/change_password'
import { REAUTH_REQUIRED } from '#constants/auth_session'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccountPasswordController {
  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(changePasswordValidator)

    await new ChangePasswordService().execute(user, payload, {
      ipAddress: resolveClientIp(request),
      signal: clientGoneSignal(ctx),
    })

    return serialize(REAUTH_REQUIRED)
  }
}
