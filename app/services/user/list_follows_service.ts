import { UserRole } from '#enums/user/user_role'
import FollowForbiddenException from '#exceptions/user/follow_forbidden_exception'
import UserNotFoundException from '#exceptions/user/user_not_found_exception'
import User from '#models/user'
import type { FollowList, FollowListItem, ListFollowsFilters } from '#types/services/user/follow'
import { paginateByCursor } from '#utils/cursor_pagination'
import { DateTime } from 'luxon'

const directions = {
  followers: { owner: 'followers.following_id', member: 'followers.follower_id' },
  following: { owner: 'followers.follower_id', member: 'followers.following_id' },
} as const

/** A lista reflete a visibilidade atual de cada perfil, independentemente dos contadores. */
export class ListFollowsService {
  /**
   * A autorização precede a consulta do titular para não revelar a existência de contas.
   * @throws {FollowForbiddenException} A lista não pertence ao solicitante e ele não é administrador.
   * @throws {UserNotFoundException} Titular ausente, removido ou inativo.
   */
  async execute(actor: User, userId: string, collection: FollowList, filters: ListFollowsFilters) {
    if (actor.id !== userId && actor.role !== UserRole.ADMIN) {
      throw new FollowForbiddenException('Apenas o titular do perfil pode consultar esta lista')
    }

    const owner = await User.query()
      .select('id')
      .where('id', userId)
      .apply((scopes) => scopes.active())
      .first()
    if (!owner) throw new UserNotFoundException()

    const { owner: ownerColumn, member } = directions[collection]
    const query = User.query()
      .join('followers', member, 'users.id')
      .where(ownerColumn, owner.id)
      .select('followers.created_at as followed_at', 'followers.id as follow_id')
      .apply((scopes) => {
        scopes.active()
        scopes.publicCard()
      })
      .where((visible) => {
        visible.apply((scopes) => scopes.approvedMissionary())
        if (collection === 'followers') visible.orWhere('role', UserRole.SUPPORTER)
      })

    // NOTE: o desempate pertence ao vínculo. O ID do cartão identifica outra entidade.
    const page = await paginateByCursor(query, filters, {
      column: 'followers.created_at',
      idColumn: 'followers.id',
      position: (user) => ({
        v: user.$extras.followed_at.toISOString(),
        id: user.$extras.follow_id,
      }),
    })
    const items = page.items.map((user): FollowListItem => ({
      user,
      followedAt: DateTime.fromJSDate(user.$extras.followed_at),
    }))
    return { ...page, items, collection }
  }
}
