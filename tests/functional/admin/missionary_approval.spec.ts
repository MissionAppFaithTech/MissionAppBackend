import { REAUTH_MAX_ATTEMPTS } from '#constants/credential_attempt'
import { MISSIONARY_INDEXING_JOB_NAME } from '#constants/missionary_search'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import Missionary from '#models/missionary'
import SecurityNotification from '#models/security_notification'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import {
  adminUrl,
  approve,
  createAdmin,
  createPendingMissionary,
} from '#tests/functional/admin/helpers'
import { createTestUser, preparedPassword, randomPassword } from '#tests/functional/auth/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { createMissionaryTestUser } from '#tests/functional/missionary/helpers'
import {
  findSecurityNotification,
  refuseNotifications,
} from '#tests/helpers/security_notification_helper'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

type ErrorBody = { code: string; message: string }

const loginUrl = () => router.builder().make('v1.auth.access_tokens.store')!
const profileUrl = (username: string) =>
  router.builder().params({ username }).make('v1.public.missionaries.show')!

async function indexingJob(userId: string) {
  const jobs = await searchIndexingQueue.getJobs(['waiting', 'active', 'completed'])
  return jobs.find(
    (job) => job.name === MISSIONARY_INDEXING_JOB_NAME && 'id' in job.data && job.data.id === userId
  )
}

test.group('Administração - aprovação de missionário', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('quem espera a aprovação passa a entrar e a aparecer para o público', async ({
    client,
    assert,
  }) => {
    const admin = await createAdmin()
    const { user, password, missionary } = await createPendingMissionary()
    const credentials = { login: user.email, password }

    const blocked = await client.post(loginUrl()).json(credentials)
    blocked.assertStatus(403)
    assert.deepInclude(blocked.body(), {
      code: 'E_APPROVAL_PENDING',
      message:
        'Seu cadastro ainda está em análise. Avisaremos por e-mail quando o acesso for liberado.',
    })
    const hidden = await client.get(profileUrl(user.username))
    hidden.assertStatus(404)

    const token = await loginAs(client, admin.user, admin.password)
    const approval = await approve(client, token, missionary.id, admin.password)
    approval.assertStatus(204)

    const allowed = await client.post(loginUrl()).json(credentials)
    allowed.assertStatus(200)
    const visible = await client.get(profileUrl(user.username))
    visible.assertStatus(200)
    const approved = await User.findOrFail(user.id)
    assert.isNotNull(approved.activedAt)
    assert.isNull(approved.emailVerifiedAt)
  })

  test('registra quem aprovou, avisa o titular e o inclui na busca', async ({ client, assert }) => {
    const admin = await createAdmin()
    const { user, missionary } = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)

    await approve(client, token, missionary.id, admin.password)

    const audit = await UserActionAudit.query().where('targetId', user.id).firstOrFail()
    assert.equal(audit.actionType, SystemAction.MEMBERSHIP_APPROVED)
    assert.equal(audit.actorId, admin.user.id)
    assert.isNotNull(audit.ipAddress)
    const notification = await findSecurityNotification(
      SecurityNotificationType.MISSIONARY_APPROVED,
      (data) => data.email === user.email
    )
    assert.equal(notification?.data.fullName, user.fullName)
    const job = await indexingJob(user.id)
    assert.deepEqual(job?.data, { id: user.id, fullName: user.fullName })
    await job?.remove()
  })

  test('aprovar de novo não muda nada nem avisa outra vez', async ({ client, assert }) => {
    const admin = await createAdmin()
    const { user, missionary } = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)

    await approve(client, token, missionary.id, admin.password)
    const repeated = await approve(client, token, missionary.id, admin.password)

    repeated.assertStatus(204)
    assert.lengthOf(await UserActionAudit.query().where('targetId', user.id), 1)
    assert.lengthOf(await SecurityNotification.query().where('userId', user.id), 1)
    const job = await indexingJob(user.id)
    await job?.remove()
  })

  test('com senha errada, não revela que o cadastro está em análise', async ({
    client,
    assert,
  }) => {
    const { user } = await createPendingMissionary()

    const password = randomPassword()
    const pending = await client.post(loginUrl()).json({ login: user.email, password })
    const unknown = await client
      .post(loginUrl())
      .json({ login: `ninguem_${uuidv7()}@example.com`, password })

    assert.equal(pending.status(), unknown.status())
    assert.deepEqual(pending.body(), unknown.body())
  })

  test('só administradores aprovam ou listam', async ({ client, assert }) => {
    const { missionary } = await createPendingMissionary()
    const others = [await createTestUser(), await createMissionaryTestUser()]

    for (const { user, password } of others) {
      const token = await loginAs(client, user, password)
      const approval = await approve(client, token, missionary.id, password)
      const list = await client.get(adminUrl.list()).bearerToken(token)
      // Um id que não existe recebe a mesma resposta: não dá para descobrir cadastros
      const unknown = await approve(client, token, uuidv7(), password)
      for (const response of [approval, list, unknown]) {
        response.assertStatus(403)
        assert.equal((response.body() as ErrorBody).code, 'E_AUTHORIZATION_FAILURE')
      }
    }
    const guest = await client.post(adminUrl.approve(missionary.id))
    guest.assertStatus(401)

    await missionary.refresh()
    assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
  })

  test('sem a senha de quem aprova, ou com a senha errada, nada muda', async ({
    client,
    assert,
  }) => {
    const admin = await createAdmin()
    const target = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)
    const { id: missionaryId } = target.missionary
    const send = (body: object) =>
      client.post(adminUrl.approve(missionaryId)).bearerToken(token).json(body)

    for (const body of [
      { missionaryId },
      { missionaryId, currentPassword: randomPassword() },
      // A senha do missionário não serve: vale só a de quem aprova
      { missionaryId, currentPassword: target.password },
    ]) {
      const response = await send(body)
      response.assertStatus(422)
      const { errors } = response.body() as { errors: { field: string }[] }
      assert.deepEqual(
        errors.map(({ field }) => field),
        ['currentPassword']
      )
    }

    await target.missionary.refresh()
    assert.equal(target.missionary.status, MissionaryStatus.PENDING_APPROVAL)
    assert.isEmpty(await UserActionAudit.query().where('targetId', target.user.id))
  })

  test('uma confirmação para um cadastro não aprova outro', async ({ client, assert }) => {
    const admin = await createAdmin()
    const [confirmed, other] = [await createPendingMissionary(), await createPendingMissionary()]
    const token = await loginAs(client, admin.user, admin.password)

    const response = await client
      .post(adminUrl.approve(other.missionary.id))
      .bearerToken(token)
      .json({ missionaryId: confirmed.missionary.id, currentPassword: admin.password })

    response.assertStatus(422)
    assert.equal((response.body() as ErrorBody).code, 'E_INVALID_ENCRYPTED_ENVELOPE')
    for (const { missionary } of [confirmed, other]) {
      await missionary.refresh()
      assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
    }
  })

  test('uma senha trocada logo depois de conferida não aprova', async ({
    client,
    assert,
    cleanup,
  }) => {
    const admin = await createAdmin()
    const { user, missionary } = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)
    const { confirm } = CurrentPasswordService.prototype
    cleanup(() => {
      CurrentPasswordService.prototype.confirm = confirm
    })
    CurrentPasswordService.prototype.confirm = async function (...args) {
      const proof = await confirm.apply(this, args)
      const passwordHash = await preparedPassword(randomPassword())
      await User.query().where('id', admin.user.id).update({ passwordHash })
      return proof
    }

    const response = await approve(client, token, missionary.id, admin.password)

    response.assertStatus(422)
    await missionary.refresh()
    assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
    assert.isEmpty(await UserActionAudit.query().where('targetId', user.id))
  })

  test('as senhas erradas contam no mesmo limite das outras mudanças da conta', async ({
    client,
    assert,
  }) => {
    const admin = await createAdmin()
    const { missionary } = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)
    for (let attempt = 0; attempt < REAUTH_MAX_ATTEMPTS; attempt++) {
      const wrong = await approve(client, token, missionary.id, randomPassword())
      wrong.assertStatus(422)
    }

    const right = await approve(client, token, missionary.id, admin.password)

    right.assertStatus(429)
    await missionary.refresh()
    assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
  })

  test('ninguém aprova o próprio cadastro', async ({ client, assert }) => {
    const { user, password, missionary } = await createPendingMissionary()
    await user.merge({ role: UserRole.ADMIN, membershipStatus: MembershipStatus.ACTIVE }).save()
    const token = await loginAs(client, user, password)

    const response = await approve(client, token, missionary.id, password)

    response.assertStatus(403)
    await missionary.refresh()
    assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
  })

  test('uma conta desativada não é reativada pela aprovação', async ({ client, assert }) => {
    const admin = await createAdmin()
    const token = await loginAs(client, admin.user, admin.password)

    for (const change of [
      { deletedAt: DateTime.now() },
      { membershipStatus: MembershipStatus.INACTIVE },
    ]) {
      const { user, missionary } = await createPendingMissionary()
      await user.merge(change).save()

      const response = await approve(client, token, missionary.id, admin.password)

      response.assertStatus(409)
      assert.equal((response.body() as ErrorBody).code, 'E_MISSIONARY_NOT_APPROVABLE')
      await missionary.refresh()
      assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
    }
  })

  test('cadastro inexistente responde 404 e id inválido, 422', async ({ client }) => {
    const admin = await createAdmin()
    const token = await loginAs(client, admin.user, admin.password)

    const missing = await approve(client, token, uuidv7(), admin.password)
    missing.assertStatus(404)
    const invalid = await approve(client, token, 'nao-e-um-id', admin.password)
    invalid.assertStatus(422)
  })

  test('sem conseguir gravar o aviso, a aprovação não acontece', async ({ client, assert }) => {
    const admin = await createAdmin()
    const { user, missionary } = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)
    await refuseNotifications()

    const response = await approve(client, token, missionary.id, admin.password)

    response.assertStatus(500)
    const unchanged = await User.findOrFail(user.id)
    assert.equal(unchanged.membershipStatus, MembershipStatus.PENDING_APPROVAL)
    assert.isEmpty(await UserActionAudit.query().where('targetId', user.id))
  })

  test('redefinir a senha é permitido, mas não libera o acesso', async ({ client }) => {
    const { user } = await createPendingMissionary()
    await client
      .post(router.builder().make('v1.auth.forgot_password.store')!)
      .json({ login: user.email })
    const reset = await findSecurityNotification(
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      (data) => data.email === user.email
    )
    const token = new URL(reset!.data.resetUrl).searchParams.get('token')
    const password = randomPassword()

    const changed = await client
      .patch(router.builder().make('v1.auth.reset_password.update')!)
      .json({ token, newPassword: password, newPasswordConfirmation: password })
    changed.assertStatus(200)

    const login = await client.post(loginUrl()).json({ login: user.email, password })
    login.assertStatus(403)
  })
})

test.group('Administração - cadastros aguardando aprovação', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('lista só quem espera, do mais recente ao mais antigo, sem dados de contato', async ({
    client,
    assert,
  }) => {
    const admin = await createAdmin()
    await Missionary.query().update({ status: MissionaryStatus.APPROVED })
    const first = await createPendingMissionary()
    const second = await createPendingMissionary()
    const approved = await createMissionaryTestUser()
    const closed = await createPendingMissionary()
    await closed.user.merge({ deletedAt: DateTime.now() }).save()
    const token = await loginAs(client, admin.user, admin.password)

    const response = await client.get(adminUrl.list()).qs({ status: 'pending' }).bearerToken(token)

    response.assertStatus(200)
    response.assertHeader('cache-control', 'private, no-store')
    const { data, meta } = response.body() as {
      data: { missionaries: Record<string, unknown>[] }
      meta: unknown
    }
    assert.deepEqual(
      data.missionaries.map(({ id }) => id),
      [second.missionary.id, first.missionary.id]
    )
    assert.sameMembers(Object.keys(data.missionaries[0]), [
      'id',
      'fullName',
      'username',
      'agency',
      'createdAt',
    ])
    assert.deepEqual(data.missionaries[0].agency, {
      id: second.agency.id,
      name: second.agency.name,
    })
    assert.deepEqual(meta, { nextCursor: null, hasMore: false })
    const raw = JSON.stringify(data)
    for (const secret of [first.user.email, second.user.email, first.user.phoneNumber]) {
      assert.notInclude(raw, secret)
    }
    assert.notInclude(raw, approved.missionary.id)
  })

  test('pagina por cursor', async ({ client, assert }) => {
    const admin = await createAdmin()
    await Missionary.query().update({ status: MissionaryStatus.APPROVED })
    const older = await createPendingMissionary()
    const newer = await createPendingMissionary()
    const token = await loginAs(client, admin.user, admin.password)
    const page = async (cursor?: string) => {
      const response = await client
        .get(adminUrl.list())
        .qs({ limit: 1, ...(cursor ? { cursor } : {}) })
        .bearerToken(token)
      return response.body() as {
        data: { missionaries: { id: string }[] }
        meta: { nextCursor: string; hasMore: boolean }
      }
    }

    const first = await page()
    const second = await page(first.meta.nextCursor)

    assert.deepEqual(
      [first, second].map(({ data }) => data.missionaries.map(({ id }) => id)),
      [[newer.missionary.id], [older.missionary.id]]
    )
    assert.isTrue(first.meta.hasMore)
    assert.isFalse(second.meta.hasMore)
  })

  test('recusa um filtro que ainda não existe', async ({ client }) => {
    const admin = await createAdmin()
    const token = await loginAs(client, admin.user, admin.password)

    const response = await client.get(adminUrl.list()).qs({ status: 'approved' }).bearerToken(token)

    response.assertStatus(422)
  })
})
