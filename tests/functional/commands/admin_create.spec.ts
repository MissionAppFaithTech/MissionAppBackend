import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { createTestUser, randomPassword } from '#tests/functional/auth/helpers'
import ace from '@adonisjs/core/services/ace'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { v7 as uuidv7 } from 'uuid'
import AdminCreate from '../../../commands/admin_create.ts'

type Answers = { email: string; password: string; confirmation?: string }

async function run({ email, password, confirmation = password }: Answers) {
  const command = await ace.create(AdminCreate, [])
  command.prompt.trap('Nome completo').replyWith('Pessoa Administradora')
  command.prompt.trap('Nome de usuário').replyWith(`adm_${uuidv7().replaceAll('-', '').slice(-12)}`)
  command.prompt.trap('E-mail').replyWith(email)
  command.prompt.trap('Telefone (ex.: +5521912345678)').replyWith('+5521912345678')
  command.prompt.trap('Gênero').chooseOption(0)
  command.prompt.trap('Senha').replyWith(password)
  command.prompt.trap('Confirme a senha').replyWith(confirmation)
  await command.exec()
  return command
}

test.group('admin:create', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('cria um administrador ativo, que consegue entrar, e registra a criação', async ({
    client,
    assert,
  }) => {
    const email = `admin_${uuidv7()}@example.com`
    const password = randomPassword()

    const command = await run({ email, password })

    command.assertSucceeded()
    const admin = await User.findByEmailOrFail(email)
    assert.equal(admin.role, UserRole.ADMIN)
    assert.equal(admin.membershipStatus, MembershipStatus.ACTIVE)
    const audit = await UserActionAudit.query().where('targetId', admin.id).firstOrFail()
    assert.equal(audit.actionType, SystemAction.ADMIN_CREATED)
    assert.isNull(audit.actorId)
    const output = JSON.stringify(command.ui.logger.getLogs())
    assert.notInclude(output, password)
    const login = await client
      .post(router.builder().make('v1.auth.access_tokens.store')!)
      .json({ login: email, password })
    login.assertStatus(200)
  })

  test('não altera nem promove uma conta que já existe', async ({ assert }) => {
    const { user } = await createTestUser()

    const command = await run({ email: user.email, password: randomPassword() })

    command.assertFailed()
    const unchanged = await User.findOrFail(user.id)
    assert.equal(unchanged.role, UserRole.SUPPORTER)
  })

  test('recusa senhas diferentes e não cria nada', async ({ assert }) => {
    const email = `admin_${uuidv7()}@example.com`

    const command = await run({
      email,
      password: randomPassword(),
      confirmation: randomPassword(),
    })

    command.assertFailed()
    assert.isNull(await User.findByEmail(email))
  })
})
