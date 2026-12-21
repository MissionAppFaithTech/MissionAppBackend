import { DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME } from '#constants/security_notification'
import type DonationSettingsUpdated from '#events/financial_config/donation_settings_updated'
import { emailQueue } from '#queues/email_queue'

export default class SendDonationSettingsUpdatedEmailListener {
  async handle(event: DonationSettingsUpdated): Promise<void> {
    await emailQueue.add(DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME, { ...event })
  }
}
