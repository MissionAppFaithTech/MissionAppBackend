import { UpdateMissionaryAboutService } from '#services/missionary/update_about_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import { missionaryProfilePayload } from '#utils/missionary_profile_payload'
import { missionaryIdValidator } from '#validators/missionary/missionary_id'
import { updateAboutValidator } from '#validators/missionary/update_about'
import type { HttpContext } from '@adonisjs/core/http'

export default class AboutController {
  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(updateAboutValidator)
    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const missionary = await new UpdateMissionaryAboutService().execute(
      auth.getUserOrFail(),
      payload,
      targetMissionaryId
    )

    const serialized = await serialize(missionaryProfilePayload(missionary))
    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
