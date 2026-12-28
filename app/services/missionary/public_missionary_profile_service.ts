import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import MissionaryProfileNotFoundException from '#exceptions/missionary/missionary_profile_not_found_exception'
import Missionary from '#models/missionary'
import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import { settleAll } from '#utils/settle_all'

export type PublicMissionaryProfileResult = {
  missionary: Missionary
  counters: { followersCount: number; followingCount: number }
}

/**
 * Leitura anônima do perfil público de missionário (RF 1.4, RF 10, ADR-0036).
 */
export class PublicMissionaryProfileService {
  #counters = new CounterBufferService()

  /**
   * Busca o perfil público visível de um missionário pelo username.
   *
   * Só é visível quem tem papel `MISSIONARY`, perfil `APPROVED`, conta `ACTIVE`
   * e não foi excluído. Qualquer outro caso responde o mesmo 404, para não
   * revelar se o username existe.
   *
   * @param username Username já normalizado (minúsculo, sem espaços).
   * @returns Missionário carregado com relações públicas.
   * @throws {MissionaryProfileNotFoundException} Perfil inexistente ou não público.
   */
  async findByUsername(username: string): Promise<Missionary> {
    const missionary = await Missionary.query()
      .where('status', MissionaryStatus.APPROVED)
      .whereHas('user', (user) => {
        user
          .where('username', username)
          .where('role', UserRole.MISSIONARY)
          .where('membershipStatus', MembershipStatus.ACTIVE)
          .whereNull('deletedAt')
      })
      .preload('user', (user) => user.preload('profilePicture'))
      .preload('agency')
      .preload('faithCommunity')
      .preload('workAddresses')
      .first()

    if (!missionary) {
      throw new MissionaryProfileNotFoundException('Perfil de missionário não encontrado')
    }

    return missionary
  }

  /**
   * Busca o perfil público combinando os contadores gravados no banco com os
   * deltas pendentes no Dragonfly (ADR-0044).
   *
   * @param username Username já normalizado (minúsculo, sem espaços).
   * @returns Missionário carregado e contadores com overlay pendente.
   * @throws {MissionaryProfileNotFoundException} Perfil inexistente ou não público.
   */
  async findWithCounters(username: string): Promise<PublicMissionaryProfileResult> {
    const missionary = await this.findByUsername(username)
    const { user } = missionary
    const [followersOverlay, followingOverlay] = await settleAll([
      this.#counters.pending('userFollowers', [user.id]),
      this.#counters.pending('userFollowing', [user.id]),
    ])

    return {
      missionary,
      counters: {
        followersCount: withPendingDelta(user.followersCount ?? 0, followersOverlay, user.id),
        followingCount: withPendingDelta(user.followingCount ?? 0, followingOverlay, user.id),
      },
    }
  }
}
