import { EMAIL_CHANGED_EMAIL_JOB_NAME } from '#constants/security_notification'
import type EmailChanged from '#events/user/email_changed'
import { enqueueEmailJob } from '#queues/email_queue'

export default class SendEmailChangedEmailListener {
  async handle(event: EmailChanged): Promise<void> {
    await enqueueEmailJob(EMAIL_CHANGED_EMAIL_JOB_NAME, { ...event })
  }
}
