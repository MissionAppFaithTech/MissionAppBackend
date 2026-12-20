import type MediaAsset from '#models/media_asset'
import { mediaAssetUrl } from '#utils/media_asset_url'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class MediaAssetTransformer extends BaseTransformer<MediaAsset> {
  toObject() {
    return {
      // NOTE: provider, bucket e fileKey são detalhes internos do storage e não
      // saem em nenhuma resposta, nem para o dono; o cliente usa só o `url`
      ...this.pick(this.resource, [
        'id',
        'mimeType',
        'fileSizeBytes',
        'purpose',
        'status',
        'createdAt',
      ]),
      url: mediaAssetUrl(this.resource),
    }
  }
}
