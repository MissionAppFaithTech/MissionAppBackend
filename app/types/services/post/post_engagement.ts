import type { CounterOverlay } from '#types/services/shared/counter_buffer'

export type PostEngagement = {
  likedPostIds: Set<string>
  likesOverlay: CounterOverlay
}

export type LikeState = {
  liked: boolean
  likesCount: number
}
