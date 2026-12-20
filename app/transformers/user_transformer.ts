import type User from '#models/user'
import { mediaAssetUrl } from '#utils/media_asset_url'
import { BaseTransformer } from '@adonisjs/core/transformers'

export type UserCounters = {
  followersCount: number
  followingCount: number
}

export default class UserTransformer extends BaseTransformer<User> {
  constructor(
    resource: User,
    private counters?: UserCounters
  ) {
    super(resource)
  }

  toObject() {
    const picture = this.resource.profilePicture

    return {
      ...this.pick(this.resource, [
        'id',
        'fullName',
        'username',
        'email',
        'phoneNumber',
        'biography',
        'profilePictureId',
        'role',
        'createdAt',
        'updatedAt',
      ]),
      followersCount: this.counters?.followersCount ?? this.resource.followersCount ?? 0,
      followingCount: this.counters?.followingCount ?? this.resource.followingCount ?? 0,
      birthDate: this.resource.birthDate?.toISODate() ?? null,
      // NOTE: null também enquanto a foto está em processamento ou sem preload de
      // `profilePicture`
      profilePictureUrl: picture ? mediaAssetUrl(picture) : null,
    }
  }
}
