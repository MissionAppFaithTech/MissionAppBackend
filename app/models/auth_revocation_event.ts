import { AuthRevocationEventSchema } from '#database/schema'
import type { RefreshIncidentReason } from '#types/services/auth/session'
import { WithCreatedAt } from './mixins/with_created_at.ts'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'
import { compose } from '@adonisjs/core/helpers'

export default class AuthRevocationEvent extends compose(
  AuthRevocationEventSchema,
  WithPrimaryUuid,
  WithCreatedAt
) {
  /** `RECOVERED`: bloqueio achado depois de uma queda, sem o motivo original. */
  declare reason: RefreshIncidentReason | 'RECOVERED'
}
