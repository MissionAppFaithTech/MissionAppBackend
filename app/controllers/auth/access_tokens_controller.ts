import User from '#models/user'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { TokenIssuanceService } from '#services/auth/token_issuance_service'
import UserTransformer from '#transformers/user_transformer'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { toDeviceMetadata } from '#utils/client_metadata'
import { loginValidator } from '#validators/user/login'
import { refreshValidator } from '#validators/user/refresh'
import type { HttpContext } from '@adonisjs/core/http'

export default class AccessTokensController {
  async store(ctx: HttpContext) {
    const { request, serialize, auth } = ctx
    const validated = await request.validateUsing(loginValidator)
    // NOTE: headers inválidos respondem 422 antes de conferir a senha, que conta a
    // tentativa (bloqueio da conta) e grava auditoria.
    const meta = await toDeviceMetadata(request)

    const user = await User.verifyCredentials(
      validated.login,
      validated.password,
      clientGoneSignal(ctx)
    )

    const tokens = await new TokenIssuanceService().issue(
      auth,
      user,
      meta,
      new RefreshTokenService(),
      new AuthRevocationService()
    )

    await user.load('profilePicture')

    const serialized = await serialize({
      ...tokens,
      user: UserTransformer.transform(user),
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }

  async destroy({ request, auth }: HttpContext) {
    const { refreshToken } = await request.validateUsing(refreshValidator)

    await new AuthRevocationService().logout(auth, refreshToken, new RefreshTokenService())

    return {
      message: 'Logged out successfully',
    }
  }
}
