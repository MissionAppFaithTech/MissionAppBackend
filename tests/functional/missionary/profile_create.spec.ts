import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import UserActionAudit from '#models/user_action_audit'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import Missionary from '#models/missionary'
import MissionaryAgency from '#models/missionary_agency'
import User from '#models/user'
import { createTestUser } from '#tests/functional/auth/helpers'
import { UserRole } from '#enums/user/user_role'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'

type TokensBody = { data: { accessToken: string } }

test.group('Missionary - profile create', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('converte SUPPORTER para MISSIONARY e cria perfil', async ({ client, assert }) => {
    const { user, password } = await createTestUser()
    const { user: agencyOwner } = await createTestUser()

    const agency = await MissionaryAgency.create({
      name: 'Agência Conversão',
      phoneNumber: '+5511911111111',
      userId: agencyOwner.id,
    })

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ missionaryAgencyId: agency.id })

    response.assertStatus(200)

    const missionary = await Missionary.findBy('userId', user.id)
    assert.isNotNull(missionary)
    assert.equal(missionary?.missionaryAgencyId, agency.id)

    const updatedUser = await User.findOrFail(user.id)
    assert.equal(updatedUser.role, UserRole.MISSIONARY)
    assert.equal((response.body() as { data: { next: string } }).data.next, 'await_approval')
  })

  test('a conversão para o acesso até a aprovação e encerra todas as sessões', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const { user: agencyOwner } = await createTestUser()
    const agency = await MissionaryAgency.create({ name: 'Agência Espera', userId: agencyOwner.id })
    const loginUrl = router.builder().make('v1.auth.access_tokens.store')!
    const login = await client.post(loginUrl).json({ login: user.email, password })
    const { accessToken, refreshToken } = (
      login.body() as { data: { accessToken: string; refreshToken: string } }
    ).data

    await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .bearerToken(accessToken)
      .json({ missionaryAgencyId: agency.id })

    const missionary = await Missionary.findByOrFail('userId', user.id)
    assert.equal(missionary.status, MissionaryStatus.PENDING_APPROVAL)
    const profile = await client
      .get(router.builder().make('v1.profile.show')!)
      .bearerToken(accessToken)
    profile.assertStatus(401)
    const refresh = await client
      .post(router.builder().make('v1.auth.refresh_tokens.store')!)
      .json({ refreshToken })
    assert.notEqual(refresh.status(), 200)
    const again = await client.post(loginUrl).json({ login: user.email, password })
    again.assertStatus(403)
    const audit = await UserActionAudit.query().where('targetId', user.id).firstOrFail()
    assert.equal(audit.actionType, SystemAction.ROLE_CHANGED)
    assert.deepEqual(audit.metadata, { from: 'SUPPORTER', to: 'MISSIONARY' })
  })

  test('sem conseguir encerrar as sessões, a conversão não acontece', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password } = await createTestUser()
    const { user: agencyOwner } = await createTestUser()
    const agency = await MissionaryAgency.create({ name: 'Agência Falha', userId: agencyOwner.id })
    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })
    const accessToken = (login.body() as TokensBody).data.accessToken
    const bump = AuthRevocationService.prototype.bumpAuthVersion
    AuthRevocationService.prototype.bumpAuthVersion = async () => {
      throw new Error('Dragonfly fora do ar')
    }
    cleanup(() => {
      AuthRevocationService.prototype.bumpAuthVersion = bump
    })

    const response = await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .bearerToken(accessToken)
      .json({ missionaryAgencyId: agency.id })

    response.assertStatus(500)
    const unchanged = await User.findOrFail(user.id)
    assert.equal(unchanged.role, UserRole.SUPPORTER)
    assert.equal(unchanged.membershipStatus, MembershipStatus.ACTIVE)
    assert.isNull(await Missionary.findBy('userId', user.id))
  })

  test('retorna 404 quando agência missionária não existe', async ({ client }) => {
    const { user, password } = await createTestUser()

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ missionaryAgencyId: '0197412f-4e70-7f96-b6eb-84f87554bf6d' })

    response.assertStatus(404)
  })

  test('retorna 409 quando usuário já possui perfil missionário', async ({ client }) => {
    const { user, password } = await createTestUser()
    const { user: agencyOwner } = await createTestUser()

    const agency = await MissionaryAgency.create({
      name: 'Agência Duplicada',
      phoneNumber: '+5511922222222',
      userId: agencyOwner.id,
    })

    await Missionary.create({
      userId: user.id,
      missionaryAgencyId: agency.id,
    })

    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })

    const accessToken = (login.body() as TokensBody).data.accessToken

    const response = await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ missionaryAgencyId: agency.id })

    response.assertStatus(409)
  })

  test('retorna 409 (não 403) para quem já virou missionário e ainda tem sessão válida', async ({
    client,
  }) => {
    const { user, password } = await createTestUser()
    const { user: agencyOwner } = await createTestUser()
    const agency = await MissionaryAgency.create({
      name: 'Agência Já Convertida',
      phoneNumber: '+5511933333333',
      userId: agencyOwner.id,
    })
    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: user.email, password })
    const accessToken = (login.body() as TokensBody).data.accessToken

    // Outra conversão venceu: o role já é MISSIONARY, mas este token ainda vale.
    await Missionary.create({ userId: user.id, missionaryAgencyId: agency.id })
    await User.query().where('id', user.id).update({ role: UserRole.MISSIONARY })

    const response = await client
      .post(router.builder().make('v1.missionary.profile.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ missionaryAgencyId: agency.id })

    response.assertStatus(409)
  })
})
