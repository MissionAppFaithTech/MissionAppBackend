import { id } from '#validators/shared/fields/id'
import vine from '@vinejs/vine'

export const approveMissionaryValidator = vine.create({
  params: vine.object({ id: id() }),
  missionaryId: id(),
  currentPassword: vine.string(),
})
