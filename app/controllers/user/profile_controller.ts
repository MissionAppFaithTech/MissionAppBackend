import InvalidEncryptedEnvelopeException from '#exceptions/shared/invalid_encrypted_envelope_exception'
import Missionary from '#models/missionary'
import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import { getSecurityEnvelopeService } from '#services/shared/crypto/security_envelope_service'
import { UpdateProfileService } from '#services/user/update_profile_service'
import CatalogReferenceTransformer from '#transformers/catalog_reference_transformer'
import UserTransformer from '#transformers/user_transformer'
import { missionaryProfilePayload } from '#utils/missionary_profile_payload'
import { updateProfileValidator } from '#validators/user/update_profile'
import type { HttpContext } from '@adonisjs/core/http'
import type { JWK } from 'jose'

function parseClientPublicKey(headerValue: string): JWK {
  try {
    const decoded = Buffer.from(headerValue.trim(), 'base64url').toString('utf8')
    const parsed = JSON.parse(decoded) as JWK
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('JWK inválido')
    }
    return parsed
  } catch {
    throw new InvalidEncryptedEnvelopeException('Header x-client-encryption-key inválido.')
  }
}

export default class ProfileController {
  async show({ auth, request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'no-store, private')

    const user = auth.getUserOrFail()
    const buffer = new CounterBufferService()
    const [, missionary, followersOverlay, followingOverlay] = await Promise.all([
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

    const clientKeyHeader = request.header('x-client-encryption-key')

    if (clientKeyHeader) {
      const clientPublicJwk = parseClientPublicKey(clientKeyHeader)
      const encryptedPii = await getSecurityEnvelopeService().sealForClient(
        clientPublicJwk,
        {
          email: user.email,
          phoneNumber: user.phoneNumber,
          identityDocument: missionary?.identityDocument ?? null,
          zip: missionary?.workAddresses?.zip ?? null,
          district: missionary?.workAddresses?.district ?? null,
        },
        'account.profile.read'
      )

      const userObject = new UserTransformer(user, {
        followersCount: withPendingDelta(user.followersCount ?? 0, followersOverlay, user.id),
        followingCount: withPendingDelta(user.followingCount ?? 0, followingOverlay, user.id),
      }).toObject()

      const extra = missionaryProfilePayload(missionary, user.faithCommunity)
      const serializedExtra = await serialize(extra)
      const dataExtra = (serializedExtra as { data: Record<string, unknown> }).data

      const sanitizedMissionary = dataExtra.missionary
        ? { ...(dataExtra.missionary as Record<string, unknown>), identityDocument: null }
        : null
      const sanitizedWorkAddress = dataExtra.workAddress
        ? {
            ...(dataExtra.workAddress as Record<string, unknown>),
            zip: null,
            district: null,
          }
        : null

      return {
        data: {
          ...dataExtra,
          user: { ...userObject, email: null, phoneNumber: null },
          missionary: sanitizedMissionary,
          workAddress: sanitizedWorkAddress,
          encryptedPii,
        },
      }
    }

    return serialize({
      user: UserTransformer.transform(user, {
        followersCount: withPendingDelta(user.followersCount ?? 0, followersOverlay, user.id),
        followingCount: withPendingDelta(user.followingCount ?? 0, followingOverlay, user.id),
      }),
      ...missionaryProfilePayload(missionary, user.faithCommunity),
    })
  }

  async update({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(updateProfileValidator)
    const updatedUser = await new UpdateProfileService().execute(user, payload)

    return serialize({
      user: UserTransformer.transform(updatedUser),
      faithCommunity: updatedUser.faithCommunity
        ? CatalogReferenceTransformer.transform(updatedUser.faithCommunity)
        : null,
    })
  }
}
