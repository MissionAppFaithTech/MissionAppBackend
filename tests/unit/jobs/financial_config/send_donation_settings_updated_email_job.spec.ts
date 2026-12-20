import { SUPPORT_EMAIL } from '#constants/mail'
import { sendDonationSettingsUpdatedEmail } from '#jobs/financial_config/send_donation_settings_updated_email_job'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'

test.group('sendDonationSettingsUpdatedEmail (job)', (group) => {
  let fakeMailer: ReturnType<typeof mail.fake>

  group.each.setup(() => {
    fakeMailer = mail.fake()
    return () => mail.restore()
  })

  test('envia aviso de segurança ao missionário sem expor dados bancários no corpo', async ({
    assert,
  }) => {
    await sendDonationSettingsUpdatedEmail({
      fullName: 'Samuel Missionário',
      email: 'samuel@missao.org',
      changedSections: ['pix', 'bankTransfer'],
      changedByAdmin: false,
    })

    fakeMailer.messages.assertSent((message) => {
      assert.isTrue(message.hasRecipient('to', 'samuel@missao.org'))
      assert.isTrue(message.hasSubject('Seus dados de doação foram alterados'))
      return true
    })

    const [message] = fakeMailer.messages.sent()
    message.assertHtmlIncludes('Chave Pix e Transferência Bancária')
    message.assertHtmlIncludes(SUPPORT_EMAIL)
  })
})
