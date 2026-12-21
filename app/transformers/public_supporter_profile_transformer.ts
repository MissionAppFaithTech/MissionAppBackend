import type User from '#models/user'
import { mediaAssetUrl } from '#utils/media_asset_url'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class PublicSupporterProfileTransformer extends BaseTransformer<User> {
  toObject() {
    const user = this.resource
    return {
      ...this.pick(user, ['id', 'username', 'fullName', 'role']),
      biography: user.biography ?? null,
      profilePictureUrl: user.profilePicture ? mediaAssetUrl(user.profilePicture) : null,
      faithCommunity: user.faithCommunity ? this.pick(user.faithCommunity, ['name']) : null,
    }
  }
}
