export type FollowState = {
  following: boolean
  followersCount: number
}

export type FollowSide = 'follower' | 'following'

export type ListFollowsFilters = {
  cursor?: string
  limit?: number
}
