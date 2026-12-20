import type Follower from '#models/follower'
import type { FollowSide } from '#types/services/user/follow'
import { mediaAssetUrl } from '#utils/media_asset_url'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * Cartão de usuário em listas de seguidores/seguindo (RF 10.6, RF 11.6):
 * apenas campos públicos de identificação (sem e-mail, telefone ou documentos).
 */
export default class FollowTransformer extends BaseTransformer<Follower> {
  constructor(
    resource: Follower,
    private side: FollowSide
  ) {
    super(resource)
  }

  toObject() {
    const user = this.resource[this.side]

    return {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      profilePictureUrl: user.profilePicture ? mediaAssetUrl(user.profilePicture) : null,
      followedAt: this.resource.createdAt,
    }
  }
}
