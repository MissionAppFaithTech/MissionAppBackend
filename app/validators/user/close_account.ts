import vine from '@vinejs/vine'

export const closeAccountValidator = vine.create({
  currentPassword: vine.string(),
})
