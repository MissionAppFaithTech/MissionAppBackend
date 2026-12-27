import { DonationSettingsService } from '#services/financial_config/donation_settings_service'
import { sanitizeConfidentialResponse } from '#services/shared/crypto/confidential_response_sealer'
import DonationSettingsTransformer from '#transformers/donation_settings_transformer'
import { clientGoneSignal } from '#utils/client_gone_signal'
import { resolveClientIp } from '#utils/client_ip'
import { updateDonationSettingsValidator } from '#validators/financial_config/update_donation_settings'
import { missionaryIdValidator } from '#validators/missionary/missionary_id'
import type { HttpContext } from '@adonisjs/core/http'

function confidentialDonationFields(
  settings: Awaited<ReturnType<DonationSettingsService['show']>>
) {
  return {
    pixKey: settings.pix?.key ?? null,
    agency: settings.bankTransfer?.agency ?? null,
    accountNumber: settings.bankTransfer?.accountNumber ?? null,
    holderName: settings.bankTransfer?.holderName ?? null,
    holderDocument: settings.bankTransfer?.holderDocument ?? null,
  }
}

export default class DonationSettingsController {
  async show(ctx: HttpContext) {
    const { auth, request, response, serialize } = ctx
    response.header('Cache-Control', 'no-store, private')

    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const settings = await new DonationSettingsService().show(
      auth.getUserOrFail(),
      targetMissionaryId
    )

    const serialized = await serialize({
      donationSettings: DonationSettingsTransformer.transform(settings),
    })

    return sanitizeConfidentialResponse(ctx, serialized, {
      purpose: 'missionary.donation_settings.read',
      data: confidentialDonationFields(settings),
    })
  }

  async update(ctx: HttpContext) {
    const { auth, request, response, serialize } = ctx
    response.header('Cache-Control', 'no-store, private')

    const payload = await request.validateUsing(updateDonationSettingsValidator)
    const {
      params: { id: targetMissionaryId },
    } = await request.validateUsing(missionaryIdValidator)

    const settings = await new DonationSettingsService().update(
      auth.getUserOrFail(),
      payload,
      { ipAddress: resolveClientIp(request), signal: clientGoneSignal(ctx) },
      targetMissionaryId
    )

    const serialized = await serialize({
      donationSettings: DonationSettingsTransformer.transform(settings),
    })

    return sanitizeConfidentialResponse(ctx, serialized, {
      purpose: 'missionary.donation_settings.read',
      data: confidentialDonationFields(settings),
    })
  }
}
