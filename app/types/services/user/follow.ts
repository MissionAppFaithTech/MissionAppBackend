import type User from '#models/user'
import type { DateTime } from 'luxon'

/** Estado do vínculo do visitante e total do perfil consultado. */
export type FollowState = {
  following: boolean
  followersCount: number
}

/** A direção determina qual usuário do vínculo aparece no cartão. */
export type FollowList = 'followers' | 'following'

/** O cursor usa o ID do vínculo, mas o cartão identifica o usuário. */
export type FollowListItem = {
  user: Pick<User, 'id' | 'username' | 'fullName' | 'role' | 'profilePicture'>
  followedAt: DateTime
}

/** Parâmetros opcionais da leitura incremental. */
export type ListFollowsFilters = {
  cursor?: string
  limit?: number
}
