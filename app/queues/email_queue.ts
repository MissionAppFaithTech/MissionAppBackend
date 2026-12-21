import { bullMQConnection } from '#config/redis'
import { QUEUE_RETRY_OPTIONS } from '#constants/queue'
import { EMAIL_QUEUE_NAME } from '#constants/mail'
import type { PASSWORD_RESET_EMAIL_JOB_NAME } from '#constants/password_reset'
import type {
  DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME,
  EMAIL_CHANGED_EMAIL_JOB_NAME,
  PASSWORD_CHANGED_EMAIL_JOB_NAME,
} from '#constants/security_notification'
import type { WELCOME_EMAIL_JOB_NAME } from '#constants/welcome_email'
import type { PasswordChangedPayload } from '#types/events/auth/password_changed'
import type { PasswordResetRequestedPayload } from '#types/events/auth/password_reset_requested'
import type { DonationSettingsUpdatedPayload } from '#types/events/financial_config/donation_settings_updated'
import type { EmailChangedPayload } from '#types/events/user/email_changed'
import type { UserRegisteredPayload } from '#types/events/user/user_registered'
import { Queue } from 'bullmq'

/**
 * Fila de produção única, compartilhada por todo email da aplicação — ver
 * `app/constants/mail.ts` pra motivo de ser uma fila só em vez de uma por
 * tipo de email. Cada listener (`SendPasswordResetEmailListener`,
 * `SendWelcomeEmailListener`) usa esta mesma instância, só variando o
 * `job.name` no `.add()`.
 *
 * NameType é explicitado pois o BullMQ v6 não reduz mais sozinho o tipo
 * default de `job.name` quando `DataTypeOrJob` é uma união.
 */
export const emailQueue = new Queue<
  | PasswordResetRequestedPayload
  | UserRegisteredPayload
  | PasswordChangedPayload
  | EmailChangedPayload
  | DonationSettingsUpdatedPayload,
  void,
  | typeof PASSWORD_RESET_EMAIL_JOB_NAME
  | typeof WELCOME_EMAIL_JOB_NAME
  | typeof PASSWORD_CHANGED_EMAIL_JOB_NAME
  | typeof EMAIL_CHANGED_EMAIL_JOB_NAME
  | typeof DONATION_SETTINGS_UPDATED_EMAIL_JOB_NAME
>(EMAIL_QUEUE_NAME, {
  connection: bullMQConnection,
  // NOTE: uma falha transitória do SMTP não pode descartar um aviso de segurança
  defaultJobOptions: QUEUE_RETRY_OPTIONS,
})
