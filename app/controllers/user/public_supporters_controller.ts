import { PublicSupporterProfileService } from '#services/user/public_supporter_profile_service'
import PublicSupporterProfileTransformer from '#transformers/public_supporter_profile_transformer'
import { publicProfileValidator } from '#validators/shared/public_profile'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'

export default class PublicSupportersController {
  @inject()
  async show({ request, serialize }: HttpContext, profiles: PublicSupporterProfileService) {
    const { params } = await request.validateUsing(publicProfileValidator)
    const supporter = await profiles.findByUsername(params.username)
    return serialize({ supporter: PublicSupporterProfileTransformer.transform(supporter) })
  }
}
