import vine from '@vinejs/vine'

export const logoutValidator = vine.create({
  fid: vine.string().uuid(),
})
