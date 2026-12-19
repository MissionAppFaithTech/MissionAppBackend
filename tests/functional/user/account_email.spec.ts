import { EMAIL_CHANGED_EMAIL_JOB_NAME } from '#constants/security_notification'
import User from '#models/user'
import { emailQueue } from '#queues/email_queue'
import { ChangeEmailService } from '#services/user/change_email_service'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

type TokensBody = { data: { accessToken: string } }
type UserBody = { data: { user: { email: string } } }

/**
 * O envio roda no worker; aqui só conferimos que a troca enfileirou o aviso
 * para o endereço anterior. Cobertura do envio:
 * `tests/unit/jobs/user/send_email_changed_email_job.spec.ts`.
 */
async function findEmailChangedJob(previousEmail: string) {
  const jobs = await emailQueue.getJobs(['waiting', 'active', 'completed'])
  const job = jobs.find(
    (candidate) =>
      candidate.name === EMAIL_CHANGED_EMAIL_JOB_NAME && candidate.data.email === previousEmail
  )
  if (!job || !('maskedNewEmail' in job.data)) return null
  return { job, data: job.data }
}

test.group('User - account email update', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('atualiza o e-mail de login mediante confirmação da senha atual', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken
    const newEmail = `novo.${Date.now()}@example.com`

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        email: newEmail,
        currentPassword: password,
      })

    response.assertStatus(200)
    const body = response.body() as UserBody
    assert.equal(body.data.user.email, newEmail)

    const persisted = await User.findOrFail(user.id)
    assert.equal(persisted.email, newEmail)

    // Login com novo e-mail funciona e login com e-mail antigo falha
    const oldLogin = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })
    oldLogin.assertStatus(400)

    const newLogin = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: newEmail, password })
    newLogin.assertStatus(200)
  })

  test('avisa o e-mail anterior com o novo endereço mascarado', async ({ client, assert }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken
    const newEmail = `novo.${Date.now()}@example.com`

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ email: newEmail, currentPassword: password })

    response.assertStatus(200)

    const enqueued = await findEmailChangedJob(user.email)
    assert.isNotNull(enqueued)
    assert.equal(enqueued?.data.maskedNewEmail, 'no***@example.com')
    assert.notInclude(JSON.stringify(enqueued?.data), newEmail)
    await enqueued?.job.remove()
  })

  test('rejeita requisição sem autenticação com 401', async ({ client }) => {
    const response = await client.patch(router.builder().make('v1.account_email.update')!).json({
      email: `anon.${Date.now()}@example.com`,
      currentPassword: randomPassword(),
    })

    response.assertStatus(401)
  })

  test('rejeita formato de e-mail inválido com 422', async ({ client, assert }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        email: 'email-invalido',
        currentPassword: password,
      })

    response.assertStatus(422)
    assert.equal((response.body() as any).errors[0].field, 'email')
  })

  test('rejeita troca de e-mail quando a senha atual está incorreta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        email: `outro.${Date.now()}@example.com`,
        currentPassword: randomPassword(),
      })

    response.assertStatus(422)
    assert.equal((response.body() as any).errors[0].field, 'currentPassword')
    assert.equal((response.body() as any).errors[0].rule, 'current_password')
    assert.isNull(await findEmailChangedJob(user.email))
  })

  test('rejeita troca de e-mail quando o novo e-mail é igual ao atual', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        email: user.email.toUpperCase(),
        currentPassword: password,
      })

    response.assertStatus(422)
    assert.equal((response.body() as any).errors[0].field, 'email')
  })

  test('rejeita troca de e-mail quando o endereço já pertence a outra conta', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const { user: otherUser } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .patch(router.builder().make('v1.account_email.update')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        email: otherUser.email,
        currentPassword: password,
      })

    response.assertStatus(422)
    assert.equal((response.body() as any).errors[0].field, 'email')
    assert.equal((response.body() as any).errors[0].rule, 'database.unique')
  })
})

test.group('User - account email update (concorrência)', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('avisa o endereço que a troca de fato substituiu, não o do snapshot', async ({ assert }) => {
    const { user: snapshot, password } = await createTestUser()
    const replaced = `intermediario.${Date.now()}@example.com`
    // Outra troca (A→B) terminou depois da autenticação desta (que ainda vê A).
    await User.query().where('id', snapshot.id).update({ email: replaced })
    const newEmail = `final.${Date.now()}@example.com`

    const updated = await new ChangeEmailService().execute(snapshot, {
      email: newEmail,
      currentPassword: password,
    })

    assert.equal(updated.email, newEmail)
    const enqueued = await findEmailChangedJob(replaced)
    assert.isNotNull(enqueued)
    assert.isNull(await findEmailChangedJob(snapshot.email))
    await enqueued?.job.remove()
  })
})
