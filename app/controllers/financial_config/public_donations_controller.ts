import { DonationSettingsService } from '#services/financial_config/donation_settings_service'
import PublicDonationTransformer from '#transformers/public_donation_transformer'
import { publicMissionaryProfileValidator } from '#validators/missionary/public_missionary_profile'
import type { HttpContext } from '@adonisjs/core/http'

export default class PublicDonationsController {
  async show({ request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'no-store, private')

    const {
      params: { username },
    } = await request.validateUsing(publicMissionaryProfileValidator)

    const settings = await new DonationSettingsService().readPublicByUsername(username)

    return serialize({
      donation: PublicDonationTransformer.transform(settings),
    })
  }
}
