import { AuthReauthAttemptSchema } from '#database/schema'
import type { CredentialAttemptStatus } from '#enums/auth/credential_attempt_status'
import { compose } from '@adonisjs/core/helpers'
import { WithCreatedAt } from './mixins/with_created_at.ts'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'

export default class AuthReauthAttempt extends compose(
  AuthReauthAttemptSchema,
  WithPrimaryUuid,
  WithCreatedAt
) {
  declare status: CredentialAttemptStatus
}
