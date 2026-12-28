import type Missionary from '#models/missionary'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class PendingMissionaryTransformer extends BaseTransformer<Missionary> {
  toObject() {
    const { id, user, agency, createdAt } = this.resource
    return {
      id,
      fullName: user.fullName,
      username: user.username,
      agency: { id: agency.id, name: agency.name },
      createdAt,
    }
  }
}
