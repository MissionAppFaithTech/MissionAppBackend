import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import Missionary from '#models/missionary'
import { paginateByCursor } from '#utils/cursor_pagination'

type PendingFilters = { cursor?: string; limit?: number }

/**
 * Missionários que esperam aprovação, do mais recente ao mais antigo. Só carrega
 * o que identifica o cadastro: nada de e-mail, telefone ou documento (ADR-0048).
 */
export class ListPendingMissionariesService {
  /**
   * @param filters Cursor e limite da página.
   * @returns Página de perfis com `user` e `agency` carregados.
   * @throws {InvalidCursorException} Cursor malformado.
   * @example
   * const page = await new ListPendingMissionariesService().execute({ limit: 20 })
   */
  async execute(filters: PendingFilters) {
    const query = Missionary.query()
      .select('id', 'userId', 'missionaryAgencyId', 'createdAt')
      .where('status', MissionaryStatus.PENDING_APPROVAL)
      .whereHas('user', (user) =>
        user.where('membershipStatus', MembershipStatus.PENDING_APPROVAL).whereNull('deletedAt')
      )
      .preload('user', (user) => user.select('id', 'fullName', 'username'))
      .preload('agency', (agency) => agency.select('id', 'name'))

    return paginateByCursor(query, filters)
  }
}
