import { sendMissionaryApprovedEmail } from '#jobs/missionary/send_missionary_approved_email_job'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'

test.group('sendMissionaryApprovedEmail (job)', (group) => {
  let fakeMailer: ReturnType<typeof mail.fake>

  group.each.setup(() => {
    fakeMailer = mail.fake()
    return () => mail.restore()
  })

  test('avisa que o acesso foi liberado e leva ao login', async ({ assert }) => {
    await sendMissionaryApprovedEmail({ fullName: 'Ana Souza', email: 'ana@example.com' })

    fakeMailer.messages.assertSent((message) => {
      assert.isTrue(message.hasRecipient('to', 'ana@example.com'))
      assert.isTrue(message.hasSubject('Seu cadastro foi aprovado'))
      return true
    })
    const [message] = fakeMailer.messages.sent()
    message.assertHtmlIncludes('Ana Souza')
    message.assertHtmlIncludes('Você já pode entrar e completar seu perfil')
    message.assertHtmlIncludes('/login')
  })
})
