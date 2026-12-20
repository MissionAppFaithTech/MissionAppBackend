import { COUNTER_PENDING_KEY_PREFIX, COUNTER_TARGETS } from '#constants/counter'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import cache from '#services/shared/cache/cache'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import type { CounterTargetName } from '#types/services/shared/counter_buffer'
import { createTestUser } from '#tests/functional/auth/helpers'
import { createMissionaryTestUser } from '#tests/functional/missionary/helpers'
import router from '@adonisjs/core/services/router'
import { v7 as uuidv7 } from 'uuid'

/** Limite de ações de engajamento por usuário na janela (engagementRateLimit). */
export const ENGAGEMENT_RATE_LIMIT = 120

export const followUrl = {
  show: (id: string) => router.builder().params({ id }).make('v1.user_follows.show')!,
  store: (id: string) => router.builder().params({ id }).make('v1.user_follows.store')!,
  destroy: (id: string) => router.builder().params({ id }).make('v1.user_follows.destroy')!,
  followers: (id: string) => router.builder().params({ id }).make('v1.followers.index')!,
  following: (id: string) => router.builder().params({ id }).make('v1.following.index')!,
}

function shortUsername(prefix = 'u'): string {
  return `${prefix}_${uuidv7().replaceAll('-', '').slice(-12)}`
}

export async function createActiveUser(role: UserRole = UserRole.SUPPORTER) {
  const created = await createTestUser()
  created.user.role = role
  created.user.username = shortUsername(role === UserRole.ADMIN ? 'a' : 's')
  created.user.membershipStatus = MembershipStatus.ACTIVE
  await created.user.save()
  return created
}

export async function createFollowableMissionary() {
  const created = await createMissionaryTestUser()
  created.user.username = shortUsername('m')
  created.user.membershipStatus = MembershipStatus.ACTIVE
  await created.user.save()
  return created
}

export async function pendingDelta(target: CounterTargetName, id: string): Promise<number> {
  const [raw] = await cache.hmget(`${COUNTER_PENDING_KEY_PREFIX}${COUNTER_TARGETS[target].key}`, [
    id,
  ])
  return Number(raw ?? 0)
}

export async function clearEngagementRateLimit(userId: string): Promise<void> {
  await cache.del(`rate_limit:engagement:user:${userId}`)
}

export async function clearCounterBuffers(): Promise<void> {
  await new CounterBufferService().clearAll()
}
