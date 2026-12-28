import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import MissionaryAgencyNotFoundException from '#exceptions/missionary/missionary_agency_not_found_exception'
import MissionaryProfileAlreadyExistsException from '#exceptions/missionary/missionary_profile_already_exists_exception'
import MissionaryProfileForbiddenException from '#exceptions/missionary/missionary_profile_forbidden_exception'
import Missionary from '#models/missionary'
import MissionaryAgency from '#models/missionary_agency'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { AuthRevocationService } from '#services/auth/auth_revocation_service'
import { RefreshTokenService } from '#services/auth/refresh_token_service'
import { isUniqueViolation } from '#utils/postgres_errors'
import db from '@adonisjs/lucid/services/db'

type CreateMissionaryProfilePayload = {
  missionaryAgencyId: string
}

type ConversionContext = { ipAddress: string | null }

/**
 * Converte um apoiador em missionário (ADR-0048). O acesso para na hora: conta e
 * perfil passam a esperar aprovação e todas as sessões são encerradas junto.
 */
export class CreateMissionaryProfileService {
  /**
   * @param actor Apoiador autenticado.
   * @param payload Agência do catálogo.
   * @param context IP de origem, gravado na auditoria.
   * @returns O perfil criado, aguardando aprovação.
   * @throws {MissionaryProfileAlreadyExistsException} Já é missionário.
   * @throws {MissionaryProfileForbiddenException} Papel diferente de apoiador.
   * @throws {MissionaryAgencyNotFoundException} Agência fora do catálogo.
   * @example
   * await new CreateMissionaryProfileService().execute(user, { missionaryAgencyId }, { ipAddress })
   */
  async execute(
    actor: User,
    payload: CreateMissionaryProfilePayload,
    context: ConversionContext
  ): Promise<Missionary> {
    // NOTE: quem já é missionário com perfil recebe 409, não 403 — inclusive o
    // pedido simultâneo que se autentica depois da conversão vencedora e antes
    // da revogação das sessões, quando o role já chega como MISSIONARY
    const existingProfile = await Missionary.findBy('userId', actor.id)
    if (existingProfile) throw this.alreadyExists()

    if (actor.role !== UserRole.SUPPORTER) {
      throw new MissionaryProfileForbiddenException(
        'Somente usuários com role SUPPORTER podem converter para missionário'
      )
    }

    const agency = await MissionaryAgency.find(payload.missionaryAgencyId)
    if (!agency) {
      throw new MissionaryAgencyNotFoundException('Agência missionária não encontrada')
    }

    return this.convert(actor, payload.missionaryAgencyId, context)
  }

  /**
   * Troca o role e cria o perfil numa transação que trava a linha do usuário:
   * conversões simultâneas esperam a primeira terminar e respondem 409, em vez
   * de baterem na `uq_missionaries_user_id` e virarem 500.
   */
  private async convert(
    actor: User,
    missionaryAgencyId: string,
    context: ConversionContext
  ): Promise<Missionary> {
    try {
      return await db.transaction(async (trx) => {
        const user = await User.query({ client: trx })
          .where('id', actor.id)
          .whereNull('deletedAt')
          .forUpdate()
          .firstOrFail()
        const existing = await Missionary.query({ client: trx }).where('userId', actor.id).first()
        if (existing) throw this.alreadyExists()

        const previousRole = user.role
        user.role = UserRole.MISSIONARY
        user.membershipStatus = MembershipStatus.PENDING_APPROVAL
        await user.save()
        const missionary = await Missionary.create(
          { userId: user.id, status: MissionaryStatus.PENDING_APPROVAL, missionaryAgencyId },
          { client: trx }
        )
        await UserActionAudit.create(
          {
            actionType: SystemAction.ROLE_CHANGED,
            actorId: user.id,
            targetId: user.id,
            ipAddress: context.ipAddress,
            metadata: { from: previousRole, to: user.role },
          },
          { client: trx }
        )

        await new AuthRevocationService().revokeAllSessionsWithin(
          user.id,
          new RefreshTokenService(),
          trx
        )
        return missionary
      })
    } catch (error) {
      if (isUniqueViolation(error, 'uq_missionaries_user_id')) throw this.alreadyExists()
      throw error
    }
  }

  private alreadyExists(): MissionaryProfileAlreadyExistsException {
    return new MissionaryProfileAlreadyExistsException(
      'Perfil missionário já existe para este usuário'
    )
  }
}
