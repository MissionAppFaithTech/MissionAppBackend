import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { createTestUser } from '#tests/functional/auth/helpers'
import { createMissionaryTestUser } from '#tests/functional/missionary/helpers'
import type { ApiClient } from '@japa/api-client'
import router from '@adonisjs/core/services/router'
import { v7 as uuidv7 } from 'uuid'

export const adminUrl = {
  list: () => router.builder().make('v1.admin.missionary_registrations.index')!,
  approve: (id: string) =>
    router.builder().params({ id }).make('v1.admin.missionary_approvals.store')!,
}

/** Aprovação como o site a envia: com a senha de quem aprova, para um só cadastro. */
export const approve = (
  client: ApiClient,
  token: string,
  missionaryId: string,
  currentPassword: string
) =>
  client
    .post(adminUrl.approve(missionaryId))
    .bearerToken(token)
    .json({ missionaryId, currentPassword })

export async function createAdmin() {
  const created = await createTestUser()
  await created.user.merge({ role: UserRole.ADMIN }).save()
  return created
}

/** Missionário recém-cadastrado, que ainda não pode entrar. */
export async function createPendingMissionary() {
  const created = await createMissionaryTestUser()
  await created.missionary.merge({ status: MissionaryStatus.PENDING_APPROVAL }).save()
  await created.user
    .merge({
      username: `p_${uuidv7().replaceAll('-', '').slice(-12)}`,
      membershipStatus: MembershipStatus.PENDING_APPROVAL,
      activedAt: null,
    })
    .save()
  return created
}
