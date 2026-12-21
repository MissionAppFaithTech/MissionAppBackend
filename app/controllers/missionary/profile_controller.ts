import { CreateMissionaryProfileService } from '#services/missionary/create_profile_service'
import { UpdateMissionaryProfileService } from '#services/missionary/update_profile_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import MissionaryTransformer from '#transformers/missionary_transformer'
import { createMissionaryProfileValidator } from '#validators/missionary/create_profile'
import { missionaryIdValidator } from '#validators/missionary/missionary_id'
import { updateProfileValidator } from '#validators/missionary/update_profile'
import type { HttpContext } from '@adonisjs/core/http'

export default class ProfileController {
  async store(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(createMissionaryProfileValidator)

    const missionary = await new CreateMissionaryProfileService().execute(
      auth.getUserOrFail(),
      payload
    )

    const serialized = await serialize({
      missionary: MissionaryTransformer.transform(missionary),
      message:
        'Perfil missionário criado com sucesso. Faça login novamente para aplicar o novo role.',
    })

    return sanitizeConfidentialResponse(ctx, serialized)
  }

  async update(ctx: HttpContext) {
    const { auth, request, serialize } = ctx
    const payload = await request.validateUsing(updateProfileValidator)
    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const missionary = await new UpdateMissionaryProfileService().execute(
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
