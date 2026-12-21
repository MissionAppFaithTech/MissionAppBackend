import { PASSWORD_CHANGED_EMAIL_JOB_NAME } from '#constants/security_notification'
import type PasswordChanged from '#events/auth/password_changed'
import { enqueueEmailJob } from '#queues/email_queue'

export default class SendPasswordChangedEmailListener {
  async handle(event: PasswordChanged): Promise<void> {
    await enqueueEmailJob(PASSWORD_CHANGED_EMAIL_JOB_NAME, { ...event })
  }
}
