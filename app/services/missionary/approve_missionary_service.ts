import { UserRole } from '#enums/user/user_role'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import type { PasswordProof } from '#services/auth/current_password_service'
import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { MembershipStatus } from '#enums/user/membership_status'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import MissionaryApproved from '#events/missionary/missionary_approved'
import MissionaryProfileNotFoundException from '#exceptions/missionary/missionary_profile_not_found_exception'
import MissionaryNotApprovableException from '#exceptions/missionary/missionary_not_approvable_exception'
import Missionary from '#models/missionary'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import MissionaryApprovalPolicy from '#policies/missionary_approval_policy'
import { impactProjectsPublicCache } from '#services/impact_project/impact_projects_service'
import { postsPublicCache } from '#services/post/posts_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { settleAll } from '#utils/settle_all'
import { AuthorizationResponse, errors } from '@adonisjs/bouncer'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'

type Approval = {
  missionaryId: string
  /** Senha de quem aprova. */
  currentPassword: string
}

type ApprovalContext = {
  ipAddress: string | null
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}

/** Libera o acesso de um missionário e publica o perfil dele (RF 1.3, ADR-0048). */
export class ApproveMissionaryService {
  /**
   * Ativa conta e perfil juntos, com auditoria e aviso na mesma transação.
   * Repetir sobre quem já foi aprovado não muda nada.
   *
   * @param actor Administrador autenticado.
   * @param approval Perfil a aprovar e senha atual do administrador.
   * @param context IP de origem, gravado na auditoria.
   * @returns Nada.
   * @throws {errors.E_AUTHORIZATION_FAILURE} O ator não é administrador ativo, ou é o próprio cadastro.
   * @throws {errors.E_VALIDATION_ERROR} Senha incorreta (campo `currentPassword`).
   * @throws {PasswordConfirmationLimitException} Limite de senhas erradas da conta atingido.
   * @throws {MissionaryProfileNotFoundException} Cadastro inexistente.
   * @throws {MissionaryNotApprovableException} Conta desativada.
   * @example
   * await new ApproveMissionaryService().execute(admin, { missionaryId, currentPassword }, { ipAddress })
   */
  async execute(actor: User, approval: Approval, context: ApprovalContext): Promise<void> {
    // Antes de travar qualquer conta: só um administrador chega às travas
    if (actor.role !== UserRole.ADMIN) {
      throw new errors.E_AUTHORIZATION_FAILURE(AuthorizationResponse.deny())
    }

    const proof = await new CurrentPasswordService().confirm(
      actor,
      approval.currentPassword,
      context.signal
    )

    const approved = await authorizedTransaction(
      actor,
      (trx) => this.approve(proof, approval.missionaryId, context, trx),
      { changesAccount: true }
    )
    if (!approved) return

    await settleAll([impactProjectsPublicCache.invalidate(), postsPublicCache.invalidate()])
    await MissionaryApproved.dispatch(approved.id, approved.fullName)
  }

  private async approve(
    proof: PasswordProof,
    missionaryId: string,
    context: ApprovalContext,
    trx: TransactionClientContract
  ): Promise<User | null> {
    const found = await Missionary.query({ client: trx })
      .select('id', 'userId')
      .where('id', missionaryId)
      .first()
    if (!found) throw new MissionaryProfileNotFoundException('Perfil missionário não encontrado')
    const { userId } = found

    // NOTE: usuários antes do perfil, e em ordem de id: a mesma ordem das demais
    // mudanças de conta, para aprovações simultâneas não se travarem
    const users = await User.query({ client: trx })
      .whereIn('id', [proof.userId, userId])
      .orderBy('id')
      .forUpdate()
    const missionary = await Missionary.query({ client: trx })
      .where('id', missionaryId)
      .forUpdate()
      .firstOrFail()

    // O ator vale como está na linha travada, não como estava na autenticação
    const admin = users.find((user) => user.id === proof.userId)
    if (!admin || !new MissionaryApprovalPolicy().approve(admin, missionary)) {
      throw new errors.E_AUTHORIZATION_FAILURE(AuthorizationResponse.deny())
    }
    CurrentPasswordService.assertCurrent(proof, admin)

    const target = users.find((user) => user.id === userId)
    if (!target || target.deletedAt || target.membershipStatus === MembershipStatus.INACTIVE) {
      throw new MissionaryNotApprovableException()
    }
    if (
      target.membershipStatus === MembershipStatus.ACTIVE &&
      missionary.status === MissionaryStatus.APPROVED
    ) {
      return null
    }

    target.membershipStatus = MembershipStatus.ACTIVE
    target.activedAt ??= DateTime.now()
    await target.save()
    missionary.status = MissionaryStatus.APPROVED
    await missionary.save()

    await UserActionAudit.create(
      {
        actionType: SystemAction.MEMBERSHIP_APPROVED,
        actorId: admin.id,
        targetId: target.id,
        ipAddress: context.ipAddress,
        metadata: { missionaryId: missionary.id },
      },
      { client: trx }
    )
    await new SecurityNotificationsService().record(
      SecurityNotificationType.MISSIONARY_APPROVED,
      { userId: target.id, data: { fullName: target.fullName, email: target.email } },
      trx
    )

    return target
  }
}
