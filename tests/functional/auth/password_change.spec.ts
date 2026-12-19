import { PASSWORD_CHANGED_EMAIL_JOB_NAME } from '#constants/security_notification'
import { emailQueue } from '#queues/email_queue'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'

type TokensBody = { data: { accessToken: string } }

const NEW_PASSWORD = randomPassword()

/**
 * O envio roda no worker; aqui só conferimos que a troca enfileirou o aviso de
 * segurança. Cobertura do envio: `tests/unit/jobs/auth/send_password_changed_email_job.spec.ts`.
 */
async function findPasswordChangedJob(email: string) {
  const jobs = await emailQueue.getJobs(['waiting', 'active', 'completed'])
  return (
    jobs.find(
      (candidate) =>
        candidate.name === PASSWORD_CHANGED_EMAIL_JOB_NAME &&
        'email' in candidate.data &&
        candidate.data.email === email
    ) ?? null
  )
}

test.group('Auth - troca de senha', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('troca de senha revoga a sessão atual e todas as demais', async ({ client }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const changePassword = await client
      .patch(router.builder().make('v1.account_password.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        currentPassword: password,
        newPassword: NEW_PASSWORD,
        newPasswordConfirmation: NEW_PASSWORD,
      })

    changePassword.assertStatus(200)

    // NOTE: auth_version foi incrementada — o token emitido antes da troca não vale mais
    const reuse = await client
      .get(router.builder().make('v1.profile.show')!)
      .header('Authorization', `Bearer ${accessToken}`)

    reuse.assertStatus(401)
  })

  test('rejeita troca de senha com senha atual incorreta', async ({ client, assert }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_password.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        currentPassword: randomPassword(),
        newPassword: NEW_PASSWORD,
        newPasswordConfirmation: NEW_PASSWORD,
      })

    response.assertStatus(422)
    assert.isNull(await findPasswordChangedJob(user.email))
  })

  test('enfileira o aviso de segurança para o e-mail da conta, sem mudar a resposta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_password.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        currentPassword: password,
        newPassword: NEW_PASSWORD,
        newPasswordConfirmation: NEW_PASSWORD,
      })

    response.assertStatus(200)
    assert.deepEqual(response.body(), { message: 'Password changed successfully' })

    const job = await findPasswordChangedJob(user.email)
    assert.isNotNull(job)
    assert.equal(job?.data.fullName, user.fullName)
    await job?.remove()
  })

  test('login com a senha nova funciona após a troca', async ({ client }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    await client
      .patch(router.builder().make('v1.account_password.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        currentPassword: password,
        newPassword: NEW_PASSWORD,
        newPasswordConfirmation: NEW_PASSWORD,
      })

    const newLogin = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password: NEW_PASSWORD })

    newLogin.assertStatus(200)
  })
})
