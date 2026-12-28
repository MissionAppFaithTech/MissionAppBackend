import { SecurityNotificationSchema } from '#database/schema'
import type { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { compose } from '@adonisjs/core/helpers'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'
import { WithTimestamps } from './mixins/with_timestamps.ts'

export default class SecurityNotification extends compose(
  SecurityNotificationSchema,
  WithPrimaryUuid,
  WithTimestamps
) {
  declare eventType: SecurityNotificationType
  declare status: SecurityNotificationStatus
}
