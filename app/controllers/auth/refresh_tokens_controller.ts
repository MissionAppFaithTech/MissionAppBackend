import User from '#models/user'
import { assertAccountCanSignIn } from '#services/auth/account_access'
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
    // NOTE: encerrar a conta ou voltar a esperar aprovação já revoga todos os
    // refresh tokens; isto só fecha a janela de um refresh concorrente
    try {
      assertAccountCanSignIn(user)
    } catch (error) {
      await refreshTokenService.revokeFamily(familyId, userId)
      throw error
    }

    const tokens = await new TokenIssuanceService().deliver(auth, user, newRaw, familyId)

    return serialize(tokens)
  }
}
