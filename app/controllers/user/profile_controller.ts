import Missionary from '#models/missionary'
import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { UpdateProfileService } from '#services/user/update_profile_service'
import CatalogReferenceTransformer from '#transformers/catalog_reference_transformer'
import UserTransformer from '#transformers/user_transformer'
import { missionaryProfilePayload } from '#utils/missionary_profile_payload'
import { updateProfileValidator } from '#validators/user/update_profile'
import { settleAll } from '#utils/settle_all'
import type { HttpContext } from '@adonisjs/core/http'

export default class ProfileController {
  async show(ctx: HttpContext) {
    const { auth, response, serialize } = ctx
    response.header('Cache-Control', 'no-store, private')

    const user = auth.getUserOrFail()
    const buffer = new CounterBufferService()
    const [, missionary, followersOverlay, followingOverlay] = await settleAll([
      user.load((loader) => {
        loader.load('profilePicture').load('faithCommunity')
      }),
      Missionary.query()
        .where('userId', user.id)
        .preload('workAddresses')
        .preload('agency')
        .preload('faithCommunity')
        .first(),
      buffer.pending('userFollowers', [user.id]),
      buffer.pending('userFollowing', [user.id]),
    ])

    const payload = await serialize({
      user: UserTransformer.transform(user, {
        followersCount: withPendingDelta(user.followersCount ?? 0, followersOverlay, user.id),
        followingCount: withPendingDelta(user.followingCount ?? 0, followingOverlay, user.id),
      }),
      ...missionaryProfilePayload(missionary, user.faithCommunity),
    })

    return sanitizeConfidentialResponse(ctx, payload, {
      purpose: 'account.profile.read',
      data: {
        email: user.email,
        phoneNumber: user.phoneNumber,
        birthDate: user.birthDate ?? null,
        identityDocument: missionary?.identityDocument ?? null,
        zip: missionary?.workAddresses?.zip ?? null,
        district: missionary?.workAddresses?.district ?? null,
      },
    })
  }

  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(updateProfileValidator)
    const updatedUser = await new UpdateProfileService().execute(user, payload)

    const serialized = await serialize({
      user: UserTransformer.transform(updatedUser),
      faithCommunity: updatedUser.faithCommunity
        ? CatalogReferenceTransformer.transform(updatedUser.faithCommunity)
        : null,
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
