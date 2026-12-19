import { SUPPORT_EMAIL } from '#constants/mail'
import { sendEmailChangedEmail } from '#jobs/user/send_email_changed_email_job'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'

test.group('sendEmailChangedEmail (job)', (group) => {
  let fakeMailer: ReturnType<typeof mail.fake>

  group.each.setup(() => {
    fakeMailer = mail.fake()
    return () => mail.restore()
  })

  test('avisa o endereço anterior, com o novo endereço mascarado e o contato do suporte', async ({
    assert,
  }) => {
    await sendEmailChangedEmail({
      fullName: 'Test User',
      email: 'antigo@example.com',
      maskedNewEmail: 'no***@example.com',
    })

    fakeMailer.messages.assertSent((message) => {
      assert.isTrue(message.hasRecipient('to', 'antigo@example.com'))
      assert.isTrue(message.hasSubject('Seu e-mail de acesso foi alterado'))
      return true
    })

    const [message] = fakeMailer.messages.sent()
    message.assertHtmlIncludes('no***@example.com')
    message.assertHtmlIncludes(SUPPORT_EMAIL)
  })
})
