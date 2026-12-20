import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import type Missionary from '#models/missionary'
import type User from '#models/user'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

/**
 * Restringe a consulta de missionários aos que `viewer` pode ver o conteúdo
 * (projeto de impacto, postagens). Usado dentro de `whereHas('missionary', …)`.
 *
 * Sempre esconde o missionário com a conta desativada (exclusão lógica). Para
 * quem não é admin nem o próprio missionário, esconde também quem não tem
 * perfil público — a mesma regra de `PublicMissionaryProfileService`: perfil
 * `APPROVED`, papel `MISSIONARY` e conta `ACTIVE`. Assim o dono vê o próprio
 * conteúdo antes da aprovação.
 *
 * @param missionary Consulta (ou subconsulta de relação) de `Missionary`.
 * @param viewer Quem consulta; `null` para o visitante anônimo (leitura pública).
 */
export function whereMissionaryVisibleTo(
  missionary: ModelQueryBuilderContract<typeof Missionary, any>,
  viewer: User | null
): void {
  missionary.whereHas('user', (user) => user.whereNull('deletedAt'))
  if (viewer?.role === UserRole.ADMIN) return

  missionary.where((visibility) => {
    visibility
      .where('status', MissionaryStatus.APPROVED)
      .whereHas('user', (user) =>
        user.where('role', UserRole.MISSIONARY).where('membershipStatus', MembershipStatus.ACTIVE)
      )
    if (viewer) visibility.orWhere('userId', viewer.id)
  })
}
