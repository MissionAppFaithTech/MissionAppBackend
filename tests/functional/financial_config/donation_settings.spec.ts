import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import FinancialConfig from '#models/financial_config'
import Missionary from '#models/missionary'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import {
  findSecurityNotification,
  refuseNotifications,
} from '#tests/helpers/security_notification_helper'
import { createActiveMissionary, createActiveSupporter } from '#tests/functional/follower/helpers'
import { randomPassword } from '#tests/functional/auth/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import type { ApiBody } from '#tests/functional/media_asset/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import { settleAll } from '#utils/settle_all'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'

const url = {
  own: () => router.builder().make('v1.missionary.donation_settings.show')!,
  ownUpdate: () => router.builder().make('v1.missionary.donation_settings.update')!,
  admin: (id: string) =>
    router.builder().params({ id }).make('v1.missionary.admin.donation_settings.show')!,
  adminUpdate: (id: string) =>
    router.builder().params({ id }).make('v1.missionary.admin.donation_settings.update')!,
  public: (username: string) =>
    router.builder().params({ username }).make('v1.public.missionaries.donation')!,
}

const bankTransfer = {
  bankName: 'Banco do Brasil',
  bankNumber: '001',
  agency: '1234-5',
  accountNumber: '12345-6',
  accountType: 'CHECKING',
  holderName: 'Samuel Missionário',
  holderDocument: '123.456.789-09',
}

const pix = { keyType: 'EMAIL', key: 'pix@missao.org' }

async function adminToken(client: ApiClient): Promise<string> {
  const { user: admin, password } = await createActiveSupporter()
  admin.role = UserRole.ADMIN
  await admin.save()
  return loginAs(client, admin, password)
}

function donationAudits(userId: string) {
  return UserActionAudit.query()
    .where('actionType', SystemAction.DONATION_SETTINGS_UPDATED)
    .where('targetId', userId)
}

async function findDonationAlert(email: string) {
  return findSecurityNotification(
    SecurityNotificationType.DONATION_SETTINGS_UPDATED,
    (data) => data.email === email
  )
}

test.group('Área de doação', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('começa com os dois métodos pendentes e responde com Cache-Control no-store', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)

    const response = await client.get(url.own()).bearerToken(token)

    response.assertStatus(200)
    assert.include(response.header('cache-control') ?? '', 'no-store')
    const settings = (response.body() as ApiBody).data.donationSettings
    assert.equal(settings.pix.status, 'PENDING')
    assert.isNull(settings.pix.key)
    assert.equal(settings.bankTransfer.status, 'PENDING')
    assert.isNull(settings.bankTransfer.agency)
  })

  test('exige currentPassword para alterar PIX/banco, mas permite editar apenas donationMessage sem senha', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)

    // Mensagem isolada não exige senha atual
    const msgOnly = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ revision: 0, donationMessage: 'Obrigado pelas orações!' })
    msgOnly.assertStatus(200)
    assert.equal(
      (msgOnly.body() as ApiBody).data.donationSettings.donationMessage,
      'Obrigado pelas orações!'
    )

    // Sem currentPassword ao alterar PIX → 422 no campo currentPassword
    const missingPwd = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ revision: 1, pix: { keyType: 'EMAIL', key: 'doe@missao.org' } })
    missingPwd.assertStatus(422)
    missingPwd.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
    assert.equal(
      (missingPwd.body() as { errors: Array<{ field: string }> }).errors[0].field,
      'currentPassword'
    )

    // Senha errada → 422 no campo currentPassword
    const wrongPwd = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 1,
        currentPassword: randomPassword(),
        pix: { keyType: 'EMAIL', key: 'doe@missao.org' },
      })
    wrongPwd.assertStatus(422)
    assert.equal(
      (wrongPwd.body() as { errors: Array<{ field: string }> }).errors[0].field,
      'currentPassword'
    )
  })

  test('sem conseguir gravar o alerta, o Pix não muda', async ({ client, assert }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    await refuseNotifications()

    const response = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 0,
        currentPassword: password,
        pix: { keyType: 'EMAIL', key: 'pix@missao.org' },
      })
    response.assertStatus(500)

    const current = await client.get(url.own()).bearerToken(token)
    assert.equal((current.body() as ApiBody).data.donationSettings.pix.status, 'PENDING')
  })

  test('configura Pix e transferência com KMS envelope, registra auditoria sem segredos e grava alerta de segurança', async ({
    client,
    assert,
  }) => {
    const { user, password, missionary } = await createActiveMissionary()
    const token = await loginAs(client, user, password)

    const response = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 0,
        currentPassword: password,
        donationMessage: 'Obrigado por apoiar!',
        pix: { keyType: 'CPF', key: '123.456.789-09' },
        bankTransfer,
      })

    response.assertStatus(200)
    assert.include(response.header('cache-control') ?? '', 'no-store')
    const current = await client.get(url.own()).bearerToken(token)
    const settings = (current.body() as ApiBody).data.donationSettings
    assert.equal(settings.donationMessage, 'Obrigado por apoiar!')
    assert.deepEqual(settings.pix, { status: 'ACTIVE', keyType: 'CPF', key: '12345678909' })
    assert.deepInclude(settings.bankTransfer, {
      status: 'ACTIVE',
      agency: '1234-5',
      accountNumber: '12345-6',
      holderDocument: '12345678909',
    })

    const row = await FinancialConfig.findByOrFail('missionaryId', missionary.id)
    for (const column of ['pixKey', 'agency', 'accountNumber', 'holderName', 'holderDocument']) {
      const stored = row[column as keyof FinancialConfig] as string
      assert.match(stored, /^kms:v1:[0-9a-f]{8}:/, `${column} deveria estar cifrado via KMS`)
    }
    assert.notInclude(row.holderDocument, '12345678909')
    assert.equal(row.bankNumber, '001')

    // Trilha de auditoria gravada sem vazar chave PIX ou dados bancários
    const audit = await UserActionAudit.query()
      .where('actionType', SystemAction.DONATION_SETTINGS_UPDATED)
      .where('targetId', user.id)
      .orderBy('createdAt', 'desc')
      .firstOrFail()
    assert.equal(audit.actorId, user.id)
    assert.notInclude(JSON.stringify(audit.metadata), '12345678909')
    assert.notInclude(JSON.stringify(audit.metadata), '12345-6')

    // Alerta de segurança enfileirado para o missionário
    const alert = await findDonationAlert(user.email)
    assert.deepEqual(alert?.data.changedSections, ['pix', 'bankTransfer'])

    const again = await client.get(url.own()).bearerToken(token)
    assert.deepEqual((again.body() as ApiBody).data.donationSettings, settings)
  })

  test('atualização parcial preserva o outro método e null volta a pendente', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const initial = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 0,
        currentPassword: password,
        pix: { keyType: 'EMAIL', key: 'Doe@Missao.org' },
        bankTransfer,
      })
    initial.assertStatus(200)

    const clearPix = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ revision: 1, currentPassword: password, pix: null })
    clearPix.assertStatus(200)

    const settings = (clearPix.body() as ApiBody).data.donationSettings
    assert.equal(settings.pix.status, 'PENDING')
    assert.isNull(settings.pix.keyType)
    assert.equal(settings.bankTransfer.status, 'ACTIVE')
  })

  test('valida chave Pix por tipo (incluindo módulo 11 de CPF/CNPJ): {label}')
    .with([
      { label: 'CPF curto', pix: { keyType: 'CPF', key: '123' }, ok: false },
      {
        label: 'CPF com dígitos repetidos',
        pix: { keyType: 'CPF', key: '00000000000' },
        ok: false,
      },
      {
        label: 'CPF com dígito verificador inválido',
        pix: { keyType: 'CPF', key: '12345678900' },
        ok: false,
      },
      { label: 'CPF válido', pix: { keyType: 'CPF', key: '123.456.789-09' }, ok: true },
      {
        label: 'CNPJ com dígito verificador inválido',
        pix: { keyType: 'CNPJ', key: '12.345.678/0001-00' },
        ok: false,
      },
      { label: 'CNPJ válido', pix: { keyType: 'CNPJ', key: '12.345.678/0001-95' }, ok: true },
      { label: 'e-mail inválido', pix: { keyType: 'EMAIL', key: 'sem-arroba' }, ok: false },
      { label: 'telefone sem DDI', pix: { keyType: 'PHONE', key: '11912345678' }, ok: false },
      { label: 'telefone E.164', pix: { keyType: 'PHONE', key: '+5511912345678' }, ok: true },
      {
        label: 'chave aleatória',
        pix: { keyType: 'RANDOM', key: '0195A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B' },
        ok: true,
      },
      { label: 'tipo desconhecido', pix: { keyType: 'BOLETO', key: 'x' }, ok: false },
    ])
    .run(async ({ client }, row) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      const response = await client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({ revision: 0, currentPassword: password, pix: row.pix })

      if (row.ok) {
        response.assertStatus(200)
      } else {
        response.assertStatus(422)
        response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
      }
    })

  test('transferência exige todos os campos, módulo 11 e donationMessage <= 500: {label}')
    .with([
      { label: 'sem titular', patch: { bankTransfer: { ...bankTransfer, holderName: undefined } } },
      {
        label: 'documento com 10 dígitos',
        patch: { bankTransfer: { ...bankTransfer, holderDocument: '1234567890' } },
      },
      {
        label: 'CPF inválido (módulo 11)',
        patch: { bankTransfer: { ...bankTransfer, holderDocument: '111.111.111-11' } },
      },
      {
        label: 'código do banco com letras',
        patch: { bankTransfer: { ...bankTransfer, bankNumber: 'BB1' } },
      },
      {
        label: 'tipo de conta desconhecido',
        patch: { bankTransfer: { ...bankTransfer, accountType: 'INVESTMENT' } },
      },
      { label: 'mensagem acima de 500 caracteres', patch: { donationMessage: 'a'.repeat(501) } },
    ])
    .run(async ({ client }, row) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      const response = await client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({ revision: 0, currentPassword: password, ...row.patch })

      response.assertStatus(422)
      response.assertBodyContains({ code: 'E_VALIDATION_ERROR' })
    })

  test('aceita CNPJ formatado com espaços nas bordas (trim antes do maxLength)', async ({
    client,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)

    const response = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 0,
        currentPassword: password,
        bankTransfer: { ...bankTransfer, holderDocument: '  12.345.678/0001-95  ' },
      })

    response.assertStatus(200)
  })

  test('apoiador não tem área de doação', async ({ client }) => {
    const { user, password } = await createActiveSupporter()
    const token = await loginAs(client, user, password)

    const response = await client.get(url.own()).bearerToken(token)

    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_MISSIONARY_PROFILE_FORBIDDEN' })
  })

  test('administrador edita só a mensagem do missionário, sem alerta por e-mail', async ({
    client,
    assert,
  }) => {
    const { user, missionary } = await createActiveMissionary()
    const token = await adminToken(client)

    const update = await client
      .patch(url.adminUpdate(missionary.id))
      .bearerToken(token)
      .json({ revision: 0, donationMessage: 'Texto revisado' })

    update.assertStatus(200)
    const settings = (update.body() as ApiBody).data.donationSettings
    assert.equal(settings.missionaryId, missionary.id)
    assert.equal(settings.donationMessage, 'Texto revisado')
    assert.equal(settings.revision, 1)
    assert.isNull(await findDonationAlert(user.email))
  })

  test('administrador não altera Pix nem transferência, e o pedido inteiro é recusado: {label}')
    .with([
      { label: 'Pix', patch: { pix: { keyType: 'PHONE', key: '+5511912345678' } } },
      { label: 'limpar o Pix', patch: { pix: null } },
      { label: 'transferência', patch: { bankTransfer } },
      { label: 'limpar a transferência', patch: { bankTransfer: null } },
    ])
    .run(async ({ client, assert }, { patch }) => {
      const { user, password, missionary } = await createActiveMissionary()
      const ownerToken = await loginAs(client, user, password)
      const saved = await client
        .patch(url.ownUpdate())
        .bearerToken(ownerToken)
        .json({ revision: 0, currentPassword: password, pix, bankTransfer })
      saved.assertStatus(200)
      const before = await client.get(url.own()).bearerToken(ownerToken)

      const response = await client
        .patch(url.adminUpdate(missionary.id))
        .bearerToken(await adminToken(client))
        .json({ revision: 1, donationMessage: 'Junto com o Pix', ...patch })

      response.assertStatus(403)
      response.assertBodyContains({ code: 'E_DONATION_METHODS_FORBIDDEN' })
      const current = await client.get(url.own()).bearerToken(ownerToken)
      assert.deepEqual(current.body(), before.body())
    })

  test('uma tela desatualizada recebe 409 e não sobrescreve a outra', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const save = (revision: number, key: string) =>
      client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({ revision, currentPassword: password, pix: { keyType: 'EMAIL', key } })
    const first = await save(0, 'primeira@missao.org')
    first.assertStatus(200)

    const stale = await save(0, 'segunda@missao.org')

    stale.assertStatus(409)
    stale.assertBodyContains({ code: 'E_DONATION_SETTINGS_STALE' })
    const current = await client.get(url.own()).bearerToken(token)
    assert.equal((current.body() as ApiBody).data.donationSettings.pix.key, 'primeira@missao.org')
    assert.lengthOf(await donationAudits(user.id), 1)
    const retried = await save(1, 'segunda@missao.org')
    retried.assertStatus(200)
  })

  test('mudar a mensagem pelo perfil também desatualiza a tela de doações', async ({ client }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const profile = await client
      .patch(router.builder().make('v1.missionary.profile.update')!)
      .bearerToken(token)
      .json({ donationMessage: 'Escrita no perfil' })
    profile.assertStatus(200)

    const stale = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ revision: 0, donationMessage: 'Escrita na outra tela' })

    stale.assertStatus(409)
  })

  test('sem a versão da tela, responde 422', async ({ client, assert }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)

    const response = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ donationMessage: 'Oi' })

    response.assertStatus(422)
    assert.equal((response.body() as { errors: { field: string }[] }).errors[0].field, 'revision')
  })

  test('reenviar os mesmos dados não pede senha, não grava nada e não avisa', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const saved = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({ revision: 0, currentPassword: password, pix, bankTransfer, donationMessage: 'Oi' })
    saved.assertStatus(200)

    // Documento sem pontuação: o mesmo valor depois da validação
    const same = await client
      .patch(url.ownUpdate())
      .bearerToken(token)
      .json({
        revision: 1,
        pix,
        bankTransfer: { ...bankTransfer, holderDocument: '12345678909' },
        donationMessage: 'Oi',
      })

    same.assertStatus(200)
    assert.deepEqual(same.body(), saved.body())
    assert.lengthOf(await donationAudits(user.id), 1)
  })

  test('a auditoria cita só a seção que mudou de fato', async ({ client, assert }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const save = (body: object) =>
      client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({ currentPassword: password, pix, ...body })
    const initial = await save({ revision: 0, bankTransfer })
    initial.assertStatus(200)

    const changed = await save({ revision: 1, bankTransfer: { ...bankTransfer, agency: '4321' } })

    changed.assertStatus(200)
    const audits = await donationAudits(user.id)
    assert.sameDeepMembers(
      audits.map(({ metadata }) => (metadata as { changedSections: string[] }).changedSections),
      [['pix', 'bankTransfer'], ['bankTransfer']]
    )
  })

  test('leitura pública mostra só métodos ativos, mascara CPF e responde Cache-Control no-store', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createActiveMissionary()
    const token = await loginAs(client, user, password)
    const saved = await client.patch(url.ownUpdate()).bearerToken(token).json({
      revision: 0,
      currentPassword: password,
      donationMessage: 'Ore por nós',
      bankTransfer,
    })
    saved.assertStatus(200)

    const response = await client
      .get(url.public(user.username!.toUpperCase()))
      .header('X-Forwarded-For', uniqueClientIp())

    response.assertStatus(200)
    assert.include(response.header('cache-control') ?? '', 'no-store')
    const donation = (response.body() as ApiBody).data.donation
    assert.equal(donation.donationMessage, 'Ore por nós')
    assert.isNull(donation.pix)
    assert.equal(donation.bankTransfer.holderDocument, '***.456.789-**')
    assert.equal(donation.bankTransfer.accountNumber, '12345-6')
    assert.notProperty(donation, 'missionaryId')
  })

  test('leitura pública de username inexistente responde 404', async ({ client }) => {
    const response = await client
      .get(url.public('nao_existe_123'))
      .header('X-Forwarded-For', uniqueClientIp())

    response.assertStatus(404)
    response.assertBodyContains({ code: 'E_MISSIONARY_PROFILE_NOT_FOUND' })
  })

  test('texto cifrado copiado de outro missionário não descriptografa', async ({
    client,
    assert,
  }) => {
    const owner = await createActiveMissionary()
    const attacker = await createActiveMissionary()
    const ownerToken = await loginAs(client, owner.user, owner.password)
    const attackerToken = await loginAs(client, attacker.user, attacker.password)
    const r1 = await client
      .patch(url.ownUpdate())
      .bearerToken(ownerToken)
      .json({
        revision: 0,
        currentPassword: owner.password,
        pix: { keyType: 'EMAIL', key: 'dono@missao.org' },
      })
    r1.assertStatus(200)
    const r2 = await client
      .patch(url.ownUpdate())
      .bearerToken(attackerToken)
      .json({
        revision: 0,
        currentPassword: attacker.password,
        pix: { keyType: 'EMAIL', key: 'outro@missao.org' },
      })
    r2.assertStatus(200)

    const ownerRow = await FinancialConfig.findByOrFail('missionaryId', owner.missionary.id)
    const attackerRow = await FinancialConfig.findByOrFail('missionaryId', attacker.missionary.id)
    attackerRow.pixKey = ownerRow.pixKey
    await attackerRow.save()

    const response = await client.get(url.own()).bearerToken(attackerToken)

    response.assertStatus(500)
    response.assertBodyContains({ code: 'E_INTERNAL_SERVER_ERROR' })
    assert.notInclude(JSON.stringify(response.body()), 'dono@missao.org')
  })
})

test.group('Área de doação - concorrência no primeiro salvamento', () => {
  test('de duas edições simultâneas, uma é salva e a outra recebe 409', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, password, missionary } = await createActiveMissionary()
    cleanup(async () => {
      await FinancialConfig.query().where('missionaryId', missionary.id).delete()
      await Missionary.query().where('id', missionary.id).delete()
      await User.query().where('id', user.id).delete()
    })

    const token = await loginAs(client, user, password)

    const [first, second] = await settleAll([
      client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({
          revision: 0,
          currentPassword: password,
          pix: { keyType: 'EMAIL', key: 'um@missao.org' },
        }),
      client
        .patch(url.ownUpdate())
        .bearerToken(token)
        .json({ revision: 0, currentPassword: password, bankTransfer }),
    ])

    assert.sameMembers([first.status(), second.status()], [200, 409])

    const rows = await FinancialConfig.query().where('missionaryId', missionary.id)
    assert.lengthOf(rows, 1)
  })
})
