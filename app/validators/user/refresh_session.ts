import vine from '@vinejs/vine'

export const refreshSessionValidator = vine.create({
  sub: vine.string().uuid(),
  fid: vine.string().uuid(),
  writerEpoch: vine.string().minLength(1).maxLength(32),
  generation: vine.number().withoutDecimals().min(0),
  refreshToken: vine.string().maxLength(64),
})
