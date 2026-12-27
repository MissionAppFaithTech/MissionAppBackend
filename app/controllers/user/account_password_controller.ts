import PasswordChanged from '#events/auth/password_changed'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { changePasswordValidator } from '#validators/user/change_password'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccountPasswordController {
  async update(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const { currentPassword, newPassword } = await request.validateUsing(changePasswordValidator)

    const signal = clientGoneSignal(ctx)
    await new CurrentPasswordService().confirm(user, currentPassword, signal)
    const prepared = await new PasswordHasherService().prepare('sensitive', newPassword, signal)

    user.passwordHash = prepared.asColumn()
    await user.save()

    await Promise.all([
      new AuthRevocationService().revokeAllSessions(user.id, new RefreshTokenService()),
      new LoginAttemptService().recordSuccess(user),
    ])

    await PasswordChanged.dispatch(user.fullName, user.email)

    return { message: 'Password changed successfully' }
  }
}
