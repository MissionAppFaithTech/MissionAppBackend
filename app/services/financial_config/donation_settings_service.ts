import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import type { PasswordProof } from '#services/auth/current_password_service'
import { DonationMethodStatus } from '#enums/financial_config/donation_method_status'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import DonationMethodsForbiddenException from '#exceptions/financial_config/donation_methods_forbidden_exception'
import DonationSettingsStaleException from '#exceptions/financial_config/donation_settings_stale_exception'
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
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { settleAll } from '#utils/settle_all'
import { FinancialDataCipher } from './financial_data_cipher.ts'

type UpdateDonationSettingsPayload = {
  /** Versão que a tela carregou. */
  revision: number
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

/** Colunas de `financial_configs` já cifradas, prontas para gravar. */
type FinancialPatch = Partial<
  Pick<
    FinancialConfig,
    | 'pixKeyType'
    | 'pixKey'
    | 'bankName'
    | 'bankNumber'
    | 'accountType'
    | 'agency'
    | 'accountNumber'
    | 'holderName'
    | 'holderDocument'
  >
>

/** O que de fato muda em relação ao que está salvo; `undefined` fica como está. */
type DonationChange = Pick<
  UpdateDonationSettingsPayload,
  'donationMessage' | 'pix' | 'bankTransfer'
>

/** Mudança pronta para gravar, com o que a autoriza. */
type PreparedChange = {
  actor: User
  missionaryId: string
  revision: number
  change: DonationChange
  sections: DonationChangedSection[]
  proof: PasswordProof | null
  patch: FinancialPatch
  context: UpdateDonationSettingsContext
}

/** Compara os valores em claro: duas cifras do mesmo valor são diferentes. */
function sameDetails<Details extends object>(
  current: Details | null,
  next: Details | null
): boolean {
  if (current === null || next === null) return current === next
  const keys = Object.keys(current) as (keyof Details)[]
  return keys.every((key) => current[key] === next[key])
}

function ifDifferent<Details extends object>(
  current: Details | null,
  next: Details | null | undefined
): Details | null | undefined {
  return next !== undefined && sameDetails(current, next) ? undefined : next
}

/**
 * Área de doação do missionário (RF 12): mensagem aos apoiadores, Pix só com
 * a chave (ADR-0039) e transferência bancária. O pagamento acontece fora do
 * app (RF 12.3); aqui só se guardam, cifrados via KMS Envelope Encryption
 * (ADR-0043), os dados para o apoiador copiar.
 *
 * Integridade (ADR-0048): só o titular altera Pix e transferência, com a senha
 * atual, e cada mudança grava auditoria (`UserActionAudit`) sem dados bancários
 * em claro e um alerta por e-mail na mesma transação. A revisão impede que uma
 * tela desatualizada sobrescreva outra.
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
      .select('id', 'donationMessage', 'donationSettingsRevision')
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
   * (volta a pendente) e objeto substitui o método inteiro. Só o que difere do
   * que está salvo conta como mudança; sem diferença, nada é gravado.
   *
   * @param actor Missionário titular, ou administrador (só a mensagem).
   * @param payload Versão carregada, senha atual e campos a mudar, já validados.
   * @param context IP de origem e cancelamento.
   * @param targetMissionaryId Missionário editado por um administrador.
   * @returns A área de doação como ficou salva, com a nova versão.
   * @throws {DonationMethodsForbiddenException} Administrador enviou Pix ou transferência.
   * @throws {DonationSettingsStaleException} A versão informada não é a atual.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual ausente ou incorreta.
   * @throws {PasswordConfirmationLimitException} Confirmações demais na conta.
   * @example
   * await service.update(user, { revision: 3, currentPassword, pix }, { ipAddress, signal })
   */
  async update(
    actor: User,
    payload: UpdateDonationSettingsPayload,
    context: UpdateDonationSettingsContext = { ipAddress: null },
    targetMissionaryId?: string
  ): Promise<DonationSettings> {
    this.assertMayChangeMethods(actor, payload)
    const missionary = await new ResolveMissionaryService().execute(actor, targetMissionaryId)
    const current = await this.read(missionary)
    if (payload.revision !== current.revision) throw new DonationSettingsStaleException()

    const change = this.changeOf(current, payload)
    if (Object.values(change).every((value) => value === undefined)) return current

    const sections = this.sectionsOf(change)
    const proof = sections.length > 0 ? await this.confirmPassword(actor, payload, context) : null
    // Antes da transação: a cifra pode depender do KMS remoto
    const patch = await this.encryptPatch(missionary.id, change)
    const { revision } = payload
    await authorizedTransaction(
      actor,
      (trx) =>
        this.save(trx, {
          actor,
          missionaryId: missionary.id,
          revision,
          change,
          sections,
          proof,
          patch,
          context,
        }),
      { changesAccount: Boolean(proof) }
    )

    await missionary.refresh()
    return this.read(missionary)
  }

  private async save(trx: TransactionClientContract, prepared: PreparedChange): Promise<void> {
    const { actor, change, proof, sections } = prepared
    // A conta antes do perfil: a mesma ordem das demais mudanças
    if (proof) await this.recheckPassword(trx, actor, proof)
    const missionary = await this.lockCurrent(trx, prepared)

    if (change.donationMessage !== undefined) missionary.donationMessage = change.donationMessage
    missionary.donationSettingsRevision += 1
    await missionary.save()
    if (sections.length > 0) await this.saveMethods(trx, missionary, prepared)
  }

  private async recheckPassword(
    trx: TransactionClientContract,
    actor: User,
    proof: PasswordProof
  ): Promise<void> {
    const account = await User.query({ client: trx })
      .where('id', actor.id)
      .forUpdate()
      .firstOrFail()
    CurrentPasswordService.assertCurrent(proof, account)
  }

  /**
   * Trava o missionário e confirma que a comparação feita antes ainda vale: toda
   * gravação sobe a versão.
   */
  private async lockCurrent(
    trx: TransactionClientContract,
    { missionaryId, revision }: PreparedChange
  ): Promise<Missionary> {
    // NOTE: a linha de `missionaries` existe antes do primeiro Pix, então travá-la
    // também serializa dois salvamentos iniciais em `financial_configs`
    const missionary = await Missionary.query({ client: trx })
      .where('id', missionaryId)
      .forUpdate()
      .firstOrFail()
    if (missionary.donationSettingsRevision !== revision) throw new DonationSettingsStaleException()
    return missionary
  }

  /** Recusa o pedido inteiro, mesmo com a mensagem junto. */
  private assertMayChangeMethods(actor: User, payload: UpdateDonationSettingsPayload): void {
    const sendsMethods = payload.pix !== undefined || payload.bankTransfer !== undefined
    if (actor.role === UserRole.ADMIN && sendsMethods) {
      throw new DonationMethodsForbiddenException()
    }
  }

  private changeOf(
    current: DonationSettings,
    payload: UpdateDonationSettingsPayload
  ): DonationChange {
    const { donationMessage } = payload
    return {
      pix: ifDifferent(current.pix, payload.pix),
      bankTransfer: ifDifferent(current.bankTransfer, payload.bankTransfer),
      donationMessage: donationMessage === current.donationMessage ? undefined : donationMessage,
    }
  }

  private sectionsOf(change: DonationChange): DonationChangedSection[] {
    const sections: DonationChangedSection[] = ['pix', 'bankTransfer']
    return sections.filter((section) => change[section] !== undefined)
  }

  private async confirmPassword(
    actor: User,
    payload: UpdateDonationSettingsPayload,
    context: UpdateDonationSettingsContext
  ): Promise<PasswordProof> {
    if (!payload.currentPassword) {
      throw fieldValidationError(
        'currentPassword',
        'required',
        'Informe sua senha atual para alterar os dados de doação.'
      )
    }
    return new CurrentPasswordService().confirm(actor, payload.currentPassword, context.signal)
  }

  private async encryptPatch(
    missionaryId: string,
    { pix, bankTransfer }: DonationChange
  ): Promise<FinancialPatch> {
    const cipher = new FinancialDataCipher(missionaryId)
    return {
      ...(pix === undefined ? {} : await this.pixPatch(cipher, pix)),
      ...(bankTransfer === undefined ? {} : await this.bankTransferPatch(cipher, bankTransfer)),
    }
  }

  private async pixPatch(
    cipher: FinancialDataCipher,
    pix: PixDetails | null
  ): Promise<FinancialPatch> {
    if (!pix) return { pixKeyType: null, pixKey: null }
    return { pixKeyType: pix.keyType, pixKey: await cipher.encrypt('pixKey', pix.key) }
  }

  private async bankTransferPatch(
    cipher: FinancialDataCipher,
    transfer: BankTransferDetails | null
  ): Promise<FinancialPatch> {
    if (!transfer) {
      return {
        bankName: null,
        bankNumber: null,
        accountType: null,
        agency: null,
        accountNumber: null,
        holderName: null,
        holderDocument: null,
      }
    }
    return {
      bankName: transfer.bankName,
      bankNumber: transfer.bankNumber,
      accountType: transfer.accountType,
      agency: await cipher.encrypt('agency', transfer.agency),
      accountNumber: await cipher.encrypt('accountNumber', transfer.accountNumber),
      holderName: await cipher.encrypt('holderName', transfer.holderName),
      holderDocument: await cipher.encrypt('holderDocument', transfer.holderDocument),
    }
  }

  /** Grava os métodos, a auditoria e o alerta ao titular na transação da mudança. */
  private async saveMethods(
    trx: TransactionClientContract,
    locked: Missionary,
    { actor, patch, sections, context }: PreparedChange
  ): Promise<void> {
    const config =
      (await FinancialConfig.query({ client: trx })
        .where('missionaryId', locked.id)
        .forUpdate()
        .first()) ?? new FinancialConfig().merge({ missionaryId: locked.id })
    config.useTransaction(trx)
    await config.merge(patch).save()

    await this.recordDonationAudit(trx, {
      actorId: actor.id,
      targetUserId: locked.userId,
      missionaryId: locked.id,
      ipAddress: context.ipAddress,
      changedSections: sections,
      config,
    })

    const owner = await User.query({ client: trx }).where('id', locked.userId).firstOrFail()
    await new SecurityNotificationsService().record(
      SecurityNotificationType.DONATION_SETTINGS_UPDATED,
      {
        userId: owner.id,
        data: {
          fullName: owner.fullName,
          email: owner.email,
          changedSections: sections,
        },
      },
      trx
    )
  }

  private async recordDonationAudit(
    trx: TransactionClientContract,
    audit: {
      actorId: string
      targetUserId: string
      missionaryId: string
      ipAddress: string | null
      changedSections: DonationChangedSection[]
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
      revision: missionary.donationSettingsRevision,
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
