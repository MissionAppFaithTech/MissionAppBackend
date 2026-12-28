import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import type Missionary from '#models/missionary'
import type User from '#models/user'
import { BasePolicy } from '@adonisjs/bouncer'

/** Quem pode analisar cadastros de missionários (ADR-0048). */
export default class MissionaryApprovalPolicy extends BasePolicy {
  /** Ver quem espera aprovação. */
  review(user: User): boolean {
    return (
      user.role === UserRole.ADMIN &&
      user.membershipStatus === MembershipStatus.ACTIVE &&
      user.deletedAt === null
    )
  }

  /** Aprovar um cadastro: nunca o próprio. */
  approve(user: User, missionary: Missionary): boolean {
    return this.review(user) && missionary.userId !== user.id
  }
}
