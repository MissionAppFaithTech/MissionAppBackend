import { UpdateMissionaryIdentityService } from '#services/missionary/update_identity_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import MissionaryTransformer from '#transformers/missionary_transformer'
import { missionaryIdValidator } from '#validators/missionary/missionary_id'
import { updateIdentityValidator } from '#validators/missionary/update_identity'
import type { HttpContext } from '@adonisjs/core/http'

export default class IdentityController {
  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(updateIdentityValidator)
    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const missionary = await new UpdateMissionaryIdentityService().execute(
      auth.getUserOrFail(),
      payload,
      targetMissionaryId
    )

    const serialized = await serialize({
      missionary: MissionaryTransformer.transform(missionary),
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
