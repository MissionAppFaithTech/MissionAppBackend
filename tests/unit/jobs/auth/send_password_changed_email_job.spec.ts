import { sendPasswordChangedEmail } from '#jobs/auth/send_password_changed_email_job'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'

test.group('sendPasswordChangedEmail (job)', (group) => {
  let fakeMailer: ReturnType<typeof mail.fake>

  group.each.setup(() => {
    fakeMailer = mail.fake()
    return () => mail.restore()
  })

  test('avisa o titular de que a senha foi alterada, com o caminho de recuperação', async ({
    assert,
  }) => {
    await sendPasswordChangedEmail({ fullName: 'Test User', email: 'test@example.com' })

    fakeMailer.messages.assertSent((message) => {
      assert.isTrue(message.hasRecipient('to', 'test@example.com'))
      assert.isTrue(message.hasSubject('Sua senha foi alterada'))
      return true
    })

    const [message] = fakeMailer.messages.sent()
    message.assertHtmlIncludes('Test User')
    message.assertHtmlIncludes('/forgot-password')
  })
})
