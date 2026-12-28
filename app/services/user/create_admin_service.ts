import type { Gender } from '#enums/user/gender'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

type CreateAdminPayload = {
  fullName: string
  username: string
  phoneNumber: string
  gender: Gender
  email: string
  password: string
}

/**
 * Cria um administrador já ativo (ADR-0048). Só é chamado no servidor, por
 * `node ace admin:create`: nenhuma rota cria ou promove administradores.
 */
export class CreateAdminService {
  /**
   * @param payload Dados já validados por `signupValidator`.
   * @returns A conta criada.
   * @example
   * const admin = await new CreateAdminService().execute(payload)
   */
  async execute(payload: CreateAdminPayload): Promise<User> {
    const password = await new PasswordHasherService().prepare('signup', payload.password)

    return db.transaction(async (trx) => {
      const admin = await User.create(
        {
          fullName: payload.fullName,
          username: payload.username,
          phoneNumber: payload.phoneNumber,
          gender: payload.gender,
          email: payload.email,
          passwordHash: password.asColumn(),
          role: UserRole.ADMIN,
          membershipStatus: MembershipStatus.ACTIVE,
          activedAt: DateTime.now(),
        },
        { client: trx }
      )
      // NOTE: sem ator: quem executou o comando não tem conta na aplicação
      await UserActionAudit.create(
        { actionType: SystemAction.ADMIN_CREATED, targetId: admin.id, metadata: { via: 'cli' } },
        { client: trx }
      )
      return admin
    })
  }
}
