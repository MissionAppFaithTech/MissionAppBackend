export type DonationChangedSection = 'pix' | 'bankTransfer'

export type DonationSettingsUpdatedPayload = {
  fullName: string
  email: string
  changedSections: DonationChangedSection[]
  changedByAdmin: boolean
}
