import type { FollowListItem } from '#types/services/user/follow'
import { mediaAssetUrl } from '#utils/media_asset_url'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class FollowTransformer extends BaseTransformer<FollowListItem> {
  toObject() {
    const { user, followedAt } = this.resource
    return {
      ...this.pick(user, ['id', 'username', 'fullName', 'role']),
      profilePictureUrl: user.profilePicture ? mediaAssetUrl(user.profilePicture) : null,
      followedAt,
    }
  }
}
