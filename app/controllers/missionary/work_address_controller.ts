import { UpsertMissionaryWorkAddressService } from '#services/missionary/upsert_work_address_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import MissionaryWorkAddressTransformer from '#transformers/missionary_work_address_transformer'
import { missionaryIdValidator } from '#validators/missionary/missionary_id'
import { updateWorkAddressValidator } from '#validators/missionary/update_work_address'
import type { HttpContext } from '@adonisjs/core/http'

export default class WorkAddressController {
  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(updateWorkAddressValidator)
    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const workAddress = await new UpsertMissionaryWorkAddressService().execute(
      auth.getUserOrFail(),
      payload,
      targetMissionaryId
    )

    const serialized = await serialize({
      workAddress: MissionaryWorkAddressTransformer.transform(workAddress),
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }
}
