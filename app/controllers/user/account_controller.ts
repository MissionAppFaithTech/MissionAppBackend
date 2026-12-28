import { MembershipStatus } from '#enums/user/membership_status'
import UserRegistered from '#events/user/user_registered'
import User from '#models/user'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { TokenIssuanceService } from '#services/auth/token_issuance_service'
import { CloseAccountService } from '#services/user/close_account_service'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { toDeviceMetadata } from '#utils/client_metadata'
import { closeAccountValidator } from '#validators/user/close_account'
import { signupValidator } from '#validators/user/signup'
import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import UserTransformer from '#transformers/user_transformer'

export default class AccountController {
  async store(ctx: HttpContext) {
    const { request, serialize, auth } = ctx
    const validated = await request.validateUsing(signupValidator)
    // NOTE: headers inválidos respondem 422 antes de criar a conta; depois disso
    // a nova tentativa falharia com "e-mail já em uso".
    const meta = await toDeviceMetadata(request)

    const prepared = await new PasswordHasherService().prepare(
      'signup',
      validated.password,
      clientGoneSignal(ctx)
    )
    const user = await User.create({
      fullName: validated.fullName,
      username: validated.username,
      phoneNumber: validated.phoneNumber,
      gender: validated.gender,
      email: validated.email,
      passwordHash: prepared.asColumn(),
      // Apoiador usa o app assim que se cadastra (ADR-0048)
      membershipStatus: MembershipStatus.ACTIVE,
      activedAt: DateTime.now(),
    })
    // NOTE: `create` não relê os defaults do banco (`role`, `biography`...). Sem o
    // refresh, o JWT sai sem o claim `role`, o evento leva `role` indefinido e a
    // resposta omite esses campos.
    await user.refresh()
    const tokens = await new TokenIssuanceService().issue(
      auth,
      user,
      meta,
      new RefreshTokenService(),
      new AuthRevocationService()
    )

    await UserRegistered.dispatch(user.id, user.fullName, user.email, user.role)

    const serialized = await serialize({
      user: UserTransformer.transform(user),
      ...tokens,
    })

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
