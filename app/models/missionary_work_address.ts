import { MissionaryWorkAddressSchema } from '#database/schema'
import { compose } from '@adonisjs/core/helpers'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Missionary from './missionary.ts'
import { WithCreatedAt } from './mixins/with_created_at.ts'
import { withEncryptedPii } from './mixins/with_encrypted_pii.ts'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'

const WithEncryptedWorkAddressPii = withEncryptedPii({
  entity: 'missionary_work_address',
  fields: ['zip', 'district'] as const,
})

export default class MissionaryWorkAddress extends compose(
  MissionaryWorkAddressSchema,
  WithPrimaryUuid,
  WithCreatedAt,
  WithEncryptedWorkAddressPii
) {
  @belongsTo(() => Missionary)
  declare missionary: BelongsTo<typeof Missionary>
}
