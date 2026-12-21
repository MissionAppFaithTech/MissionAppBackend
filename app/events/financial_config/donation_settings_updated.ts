import type { DonationChangedSection } from '#types/events/financial_config/donation_settings_updated'
import { BaseEvent } from '@adonisjs/core/events'

/**
 * Disparado após alteração da chave PIX ou dos dados bancários de doação.
 * Não transporta dados bancários no payload (apenas quais seções mudaram).
 */
export default class DonationSettingsUpdated extends BaseEvent {
  constructor(
    readonly fullName: string,
    readonly email: string,
    readonly changedSections: DonationChangedSection[],
    readonly changedByAdmin: boolean
  ) {
    super()
  }
}
