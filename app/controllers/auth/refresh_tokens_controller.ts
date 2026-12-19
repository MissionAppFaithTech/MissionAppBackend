import { ACCOUNT_DEACTIVATED_MESSAGE } from '#constants/user'
import AccountDeactivatedException from '#exceptions/auth/account_deactivated_exception'
import User from '#models/user'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { TokenIssuanceService } from '#services/auth/token_issuance_service'
import { toDeviceMetadata } from '#utils/client_metadata'
import { refreshValidator } from '#validators/user/refresh'
import type { HttpContext } from '@adonisjs/core/http'

export default class RefreshTokensController {
  async store({ request, serialize, auth }: HttpContext) {
    const validated = await request.validateUsing(refreshValidator)
    const meta = await toDeviceMetadata(request)

    const refreshTokenService = new RefreshTokenService()
    const { userId, newRaw, familyId } = await refreshTokenService.rotate(
      validated.refreshToken,
      meta,
      new AuthRevocationService()
    )

    const user = await User.findOrFail(userId)
    // NOTE: o encerramento já revoga todos os refresh tokens; isto só fecha a
    // janela de um refresh concorrente com o encerramento
    if (user.deletedAt) {
      await refreshTokenService.revokeFamily(familyId, userId)
      throw new AccountDeactivatedException(ACCOUNT_DEACTIVATED_MESSAGE)
    }

    const tokens = await new TokenIssuanceService().deliver(auth, user, newRaw, familyId)

    return serialize(tokens)
  }
}
