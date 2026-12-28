import { AuthSessionSchema } from '#database/schema'
import type { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'
import { compose } from '@adonisjs/core/helpers'

export default class AuthSession extends compose(AuthSessionSchema, WithPrimaryUuid) {
  declare revocationReason: SessionRevocationReason | null
}
