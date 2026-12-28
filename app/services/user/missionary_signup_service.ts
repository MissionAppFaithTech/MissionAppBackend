import type { IdentityType } from '#enums/missionary/identity_type'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import type { Gender } from '#enums/user/gender'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import UserRegistered from '#events/user/user_registered'
import FaithCommunity from '#models/faith_community'
import Missionary from '#models/missionary'
import MissionaryAgency from '#models/missionary_agency'
import User from '#models/user'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import type { PreparedPassword } from '#services/auth/prepared_password'
import { FaithCommunitiesService } from '#services/missionary/faith_communities_service'
import { IdentityDocumentService } from '#services/missionary/identity_document_service'
import { MissionaryAgenciesService } from '#services/missionary/missionary_agencies_service'
import { fieldValidationError } from '#utils/field_validation_error'
import { uniqueViolationFieldError } from '#utils/unique_violation_field_error'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { DateTime } from 'luxon'

type CatalogItemPayload = {
  name: string
  phoneNumber?: string
  addressLine1?: string
  addressLine2?: string
  city?: string
  state?: string
  country?: string
  postalCode?: string
  website?: string
}

type MissionarySignupPayload = {
  fullName: string
  username: string
  phoneNumber: string
  gender: Gender
  email: string
  password: string
  birthDate: DateTime
  identityType?: IdentityType
  identityDocument?: string
  aboutMe?: string
  missionaryAgencyId?: string
  missionaryAgency?: CatalogItemPayload
  faithCommunityId?: string
  faithCommunity?: CatalogItemPayload & { pastorName?: string; pastorPhone?: string }
}

/**
 * Cadastra um missionário numa única transação: conta e perfil aguardando
 * aprovação (ADR-0048) e, quando o candidato não encontra a sua no
 * catálogo, a agência e a comunidade de fé novas (registradas em nome dele).
 * Uma falha em qualquer etapa desfaz tudo — não sobra conta pela metade.
 *
 * @throws {AuthBusyException} Fila de senhas cheia; nada foi gravado.
 * @returns O usuário criado e o perfil com `agency`, `faithCommunity` e
 * `workAddresses` carregados.
 */
export class MissionarySignupService {
  async execute(
    payload: MissionarySignupPayload,
    signal?: AbortSignal
  ): Promise<{ user: User; missionary: Missionary }> {
    this.assertSingleChoice(payload)
    if (payload.identityType && payload.identityDocument) {
      await new IdentityDocumentService().assertAvailable(
        payload.identityType,
        payload.identityDocument
      )
    }

    // NOTE: antes da transação: a espera na fila de senhas não segura conexão (ADR-0047)
    const password = await new PasswordHasherService().prepare('signup', payload.password, signal)
    const result = await this.createAccount(payload, password).catch((error: unknown) => {
      // NOTE: dois cadastros simultâneos passam pela pré-checagem; o índice
      // único decide e a perdedora recebe o erro no campo, não um 500
      throw uniqueViolationFieldError(error, payload.identityType) ?? error
    })

    await result.missionary.refresh()
    await result.missionary.load((loader) => {
      loader.load('agency').load('faithCommunity').load('workAddresses')
    })

    await UserRegistered.dispatch(
      result.user.id,
      result.user.fullName,
      result.user.email,
      result.user.role
    )

    return result
  }

  /** Conta, perfil e catálogos novos na mesma transação. */
  private createAccount(payload: MissionarySignupPayload, password: PreparedPassword) {
    return db.transaction(async (trx) => {
      const user = await User.create(
        {
          fullName: payload.fullName,
          username: payload.username,
          phoneNumber: payload.phoneNumber,
          gender: payload.gender,
          email: payload.email,
          passwordHash: password.asColumn(),
          birthDate: payload.birthDate.toISODate(),
          role: UserRole.MISSIONARY,
          membershipStatus: MembershipStatus.PENDING_APPROVAL,
        },
        { client: trx }
      )
      // NOTE: `create` não relê os defaults do banco (`biography`...);
      // sem o refresh a resposta sai incompleta
      await user.refresh()

      const missionaryAgencyId = await this.resolveAgency(user, payload, trx)
      const faithCommunityId = await this.resolveFaithCommunity(user, payload, trx)

      const missionary = await Missionary.create(
        {
          userId: user.id,
          status: MissionaryStatus.PENDING_APPROVAL,
          missionaryAgencyId,
          faithCommunityId,
          identityType: payload.identityType ?? null,
          identityDocument: payload.identityDocument ?? null,
          aboutMe: payload.aboutMe ?? null,
        },
        { client: trx }
      )

      return { user, missionary }
    })
  }

  private assertSingleChoice(payload: MissionarySignupPayload): void {
    const agencyChoices = [payload.missionaryAgencyId, payload.missionaryAgency].filter(Boolean)
    if (agencyChoices.length !== 1) {
      throw fieldValidationError(
        'missionaryAgencyId',
        'required',
        'Informe uma agência do catálogo (missionaryAgencyId) ou os dados de uma nova (missionaryAgency)'
      )
    }

    if (payload.faithCommunityId && payload.faithCommunity) {
      throw fieldValidationError(
        'faithCommunityId',
        'exclusive',
        'Informe a comunidade do catálogo ou os dados de uma nova, não os dois'
      )
    }
  }

  private async resolveAgency(
    user: User,
    payload: MissionarySignupPayload,
    trx: TransactionClientContract
  ): Promise<string> {
    if (payload.missionaryAgency) {
      const agency = await new MissionaryAgenciesService().create(
        user,
        payload.missionaryAgency,
        trx
      )
      return agency.id
    }

    const agency = await MissionaryAgency.find(payload.missionaryAgencyId!, { client: trx })
    if (!agency) {
      throw fieldValidationError(
        'missionaryAgencyId',
        'database.exists',
        'Agência missionária informada não existe'
      )
    }
    return agency.id
  }

  private async resolveFaithCommunity(
    user: User,
    payload: MissionarySignupPayload,
    trx: TransactionClientContract
  ): Promise<string | null> {
    if (payload.faithCommunity) {
      const community = await new FaithCommunitiesService().create(
        user,
        payload.faithCommunity,
        trx
      )
      return community.id
    }

    if (!payload.faithCommunityId) return null

    const community = await FaithCommunity.find(payload.faithCommunityId, { client: trx })
    if (!community) {
      throw fieldValidationError(
        'faithCommunityId',
        'database.exists',
        'Comunidade de fé informada não existe'
      )
    }
    return community.id
  }
}
