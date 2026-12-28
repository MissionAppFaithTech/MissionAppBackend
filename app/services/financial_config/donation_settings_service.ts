import type { PasswordProof } from '#services/auth/current_password_service'
import { DonationMethodStatus } from '#enums/financial_config/donation_method_status'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import MissionaryProfileNotFoundException from '#exceptions/missionary/missionary_profile_not_found_exception'
import FinancialConfig from '#models/financial_config'
import Missionary from '#models/missionary'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { ResolveMissionaryService } from '#services/missionary/resolve_missionary_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import type { DonationChangedSection } from '#types/services/security_notification/security_notification'
import type {
  BankTransferDetails,
  DonationSettings,
  PixDetails,
} from '#types/services/financial_config/donation_settings'
import { fieldValidationError } from '#utils/field_validation_error'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { settleAll } from '#utils/settle_all'
import { FinancialDataCipher } from './financial_data_cipher.ts'

type UpdateDonationSettingsPayload = {
  currentPassword?: string
  donationMessage?: string | null
  pix?: PixDetails | null
  bankTransfer?: BankTransferDetails | null
}

type UpdateDonationSettingsContext = {
  ipAddress: string | null
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}

/**
 * Área de doação do missionário (RF 12): mensagem aos apoiadores, Pix só com
 * a chave (ADR-0039) e transferência bancária. O pagamento acontece fora do
 * app (RF 12.3); aqui só se guardam, cifrados via KMS Envelope Encryption
 * (ADR-0043), os dados para o apoiador copiar.
 *
 * Integridade: alterações de PIX ou transferência bancária exigem confirmação
 * de senha atual pelo titular, gravam trilha de auditoria (`UserActionAudit`)
 * sem dados bancários em claro e um alerta de segurança por e-mail, tudo na
 * mesma transação (ADR-0048).
 */
export class DonationSettingsService {
  /**
   * Configuração do missionário do ator (ou do `targetMissionaryId`, se ADMIN).
   */
  async show(actor: User, targetMissionaryId?: string): Promise<DonationSettings> {
    const missionary = await new ResolveMissionaryService().execute(actor, targetMissionaryId)
    return this.read(missionary)
  }

  /**
   * Leitura pública enxuta: busca apenas o missionário público visível sem
   * carregar relações desnecessárias (agência, comunidade, endereço, avatar).
   *
   * @throws {MissionaryProfileNotFoundException} Perfil inexistente ou não público.
   */
  async readPublicByUsername(username: string): Promise<DonationSettings> {
    const missionary = await Missionary.query()
      .select('id', 'donationMessage')
      .where('status', MissionaryStatus.APPROVED)
      .whereHas('user', (user) => {
        user
          .where('username', username)
          .where('role', UserRole.MISSIONARY)
          .where('membershipStatus', MembershipStatus.ACTIVE)
          .whereNull('deletedAt')
      })
      .first()

    if (!missionary) {
      throw new MissionaryProfileNotFoundException('Perfil de missionário não encontrado')
    }

    return this.read(missionary)
  }

  /**
   * Atualiza parcialmente: campo omitido fica como está, `null` limpa o método
   * (volta a pendente) e objeto substitui o método inteiro.
   */
  async update(
    actor: User,
    payload: UpdateDonationSettingsPayload,
    context: UpdateDonationSettingsContext = { ipAddress: null },
    targetMissionaryId?: string
  ): Promise<DonationSettings> {
    const missionary = await new ResolveMissionaryService().execute(actor, targetMissionaryId)
    const changedSections: DonationChangedSection[] = []
    if (payload.pix !== undefined) changedSections.push('pix')
    if (payload.bankTransfer !== undefined) changedSections.push('bankTransfer')

    const changesFinancialMethods = changedSections.length > 0
    const changedByAdmin = actor.role === UserRole.ADMIN

    let proof: PasswordProof | null = null
    // NOTE: alterar apenas `donationMessage` não exige reautenticação;
    // alterações em chave PIX ou transferência exigem `currentPassword` do titular.
    if (changesFinancialMethods && !changedByAdmin) {
      if (!payload.currentPassword) {
        throw fieldValidationError(
          'currentPassword',
          'required',
          'Informe sua senha atual para alterar os dados de doação.'
        )
      }
      proof = await new CurrentPasswordService().confirm(
        actor,
        payload.currentPassword,
        context.signal
      )
    }

    const cipher = new FinancialDataCipher(missionary.id)

    await db.transaction(async (trx) => {
      if (proof) {
        // A conta antes do perfil: a mesma ordem das demais mudanças
        const locked = await User.query({ client: trx })
          .where('id', actor.id)
          .forUpdate()
          .firstOrFail()
        CurrentPasswordService.assertCurrent(proof, locked)
      }
      await this.persistDonationTransaction({
        trx,
        actor,
        missionary,
        payload,
        context,
        cipher,
        changedSections,
        changedByAdmin,
      })
    })

    return this.read(missionary)
  }

  private async persistDonationTransaction(params: {
    trx: TransactionClientContract
    actor: User
    missionary: Missionary
    payload: UpdateDonationSettingsPayload
    context: UpdateDonationSettingsContext
    cipher: FinancialDataCipher
    changedSections: DonationChangedSection[]
    changedByAdmin: boolean
  }): Promise<void> {
    const { trx, actor, missionary, payload, context, cipher, changedSections, changedByAdmin } =
      params

    // NOTE: tranca a linha pai em `missionaries` primeiro — `SELECT ... FOR UPDATE`
    // em `financial_configs` não tranca nada quando a linha 1:1 ainda não existe,
    // causando unique violation 23505 em dois salvamentos iniciais simultâneos.
    const lockedMissionary = await Missionary.query({ client: trx })
      .where('id', missionary.id)
      .forUpdate()
      .firstOrFail()

    if (payload.donationMessage !== undefined) {
      lockedMissionary.useTransaction(trx)
      lockedMissionary.donationMessage = payload.donationMessage
      await lockedMissionary.save()
      missionary.donationMessage = payload.donationMessage
    }

    if (changedSections.length === 0) {
      return
    }

    const config =
      (await FinancialConfig.query({ client: trx })
        .where('missionaryId', missionary.id)
        .forUpdate()
        .first()) ?? new FinancialConfig().merge({ missionaryId: missionary.id })
    config.useTransaction(trx)

    await this.applyPixPatch(config, cipher, payload.pix)
    await this.applyBankTransferPatch(config, cipher, payload.bankTransfer)
    await config.save()

    await this.recordDonationAudit(trx, {
      actorId: actor.id,
      targetUserId: lockedMissionary.userId,
      missionaryId: lockedMissionary.id,
      ipAddress: context.ipAddress,
      changedSections,
      changedByAdmin,
      config,
    })

    const owner = await User.query({ client: trx })
      .where('id', lockedMissionary.userId)
      .firstOrFail()
    await new SecurityNotificationsService().record(
      SecurityNotificationType.DONATION_SETTINGS_UPDATED,
      {
        userId: owner.id,
        data: { fullName: owner.fullName, email: owner.email, changedSections, changedByAdmin },
      },
      trx
    )
  }

  private async applyPixPatch(
    config: FinancialConfig,
    cipher: FinancialDataCipher,
    pix: UpdateDonationSettingsPayload['pix']
  ): Promise<void> {
    if (pix === undefined) return
    config.merge({
      pixKeyType: pix?.keyType ?? null,
      pixKey: await cipher.encrypt('pixKey', pix?.key ?? null),
    })
  }

  private async applyBankTransferPatch(
    config: FinancialConfig,
    cipher: FinancialDataCipher,
    transfer: UpdateDonationSettingsPayload['bankTransfer']
  ): Promise<void> {
    if (transfer === undefined) return
    config.merge({
      bankName: transfer?.bankName ?? null,
      bankNumber: transfer?.bankNumber ?? null,
      accountType: transfer?.accountType ?? null,
      agency: await cipher.encrypt('agency', transfer?.agency ?? null),
      accountNumber: await cipher.encrypt('accountNumber', transfer?.accountNumber ?? null),
      holderName: await cipher.encrypt('holderName', transfer?.holderName ?? null),
      holderDocument: await cipher.encrypt('holderDocument', transfer?.holderDocument ?? null),
    })
  }

  private async recordDonationAudit(
    trx: TransactionClientContract,
    audit: {
      actorId: string
      targetUserId: string
      missionaryId: string
      ipAddress: string | null
      changedSections: DonationChangedSection[]
      changedByAdmin: boolean
      config: FinancialConfig
    }
  ): Promise<void> {
    // NOTE: metadata de auditoria nunca grava chave PIX nem dados bancários em claro
    const pixStatus =
      audit.config.pixKey && audit.config.pixKeyType
        ? DonationMethodStatus.ACTIVE
        : DonationMethodStatus.PENDING
    const bankTransferStatus =
      audit.config.bankName && audit.config.agency && audit.config.accountNumber
        ? DonationMethodStatus.ACTIVE
        : DonationMethodStatus.PENDING

    await UserActionAudit.create(
      {
        actionType: SystemAction.DONATION_SETTINGS_UPDATED,
        actorId: audit.actorId,
        targetId: audit.targetUserId,
        ipAddress: audit.ipAddress,
        metadata: {
          missionaryId: audit.missionaryId,
          changedSections: audit.changedSections,
          changedByAdmin: audit.changedByAdmin,
          pixStatus,
          bankTransferStatus,
        },
      },
      { client: trx }
    )
  }

  /**
   * Lê e descriptografa a configuração de um missionário já resolvido.
   */
  async read(missionary: Missionary): Promise<DonationSettings> {
    const config = await FinancialConfig.findBy('missionaryId', missionary.id)

    return {
      missionaryId: missionary.id,
      donationMessage: missionary.donationMessage ?? null,
      pix: config ? await this.pixOf(config) : null,
      bankTransfer: config ? await this.bankTransferOf(config) : null,
    }
  }

  private async pixOf(config: FinancialConfig): Promise<PixDetails | null> {
    const cipher = new FinancialDataCipher(config.missionaryId)
    const key = await cipher.decrypt('pixKey', config.pixKey)

    if (!key || !config.pixKeyType) return null
    return { keyType: config.pixKeyType, key }
  }

  private async bankTransferOf(config: FinancialConfig): Promise<BankTransferDetails | null> {
    const cipher = new FinancialDataCipher(config.missionaryId)
    const [agency, accountNumber, holderName, holderDocument] = await settleAll([
      cipher.decrypt('agency', config.agency),
      cipher.decrypt('accountNumber', config.accountNumber),
      cipher.decrypt('holderName', config.holderName),
      cipher.decrypt('holderDocument', config.holderDocument),
    ])

    if (
      !config.bankName ||
      !config.bankNumber ||
      !config.accountType ||
      !agency ||
      !accountNumber ||
      !holderName ||
      !holderDocument
    ) {
      return null
    }

    return {
      bankName: config.bankName,
      bankNumber: config.bankNumber,
      accountType: config.accountType,
      agency,
      accountNumber,
      holderName,
      holderDocument,
    }
  }
}
