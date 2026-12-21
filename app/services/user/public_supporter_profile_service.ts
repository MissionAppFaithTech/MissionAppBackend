import { UserRole } from '#enums/user/user_role'
import SupporterProfileNotFoundException from '#exceptions/user/supporter_profile_not_found_exception'
import User from '#models/user'

/** Leitura pública sem carregar credenciais nem dados de contato cifrados. */
export class PublicSupporterProfileService {
  /**
   * @param username Nome de usuário normalizado.
   * @throws {SupporterProfileNotFoundException} Mesmo erro para contas ausentes e não públicas.
   */
  async findByUsername(username: string): Promise<User> {
    const supporter = await User.query()
      .select('biography', 'faithCommunityId')
      .where('username', username)
      .where('role', UserRole.SUPPORTER)
      .apply((scopes) => {
        scopes.active()
        scopes.publicCard()
      })
      .preload('faithCommunity', (community) => community.select('id', 'name'))
      .first()

    if (!supporter) throw new SupporterProfileNotFoundException('Perfil de apoiador não encontrado')
    return supporter
  }
}
