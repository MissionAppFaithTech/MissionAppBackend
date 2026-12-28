// fallow-ignore-file circular-dependency -- relacionamento Lucid com lazy loading via callback; ciclo inexistente em runtime
import { UserSchema } from '#database/schema'
import { Gender } from '#enums/user/gender'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { compose } from '@adonisjs/core/helpers'
import { belongsTo, hasMany, scope } from '@adonisjs/lucid/orm'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import { Filterable } from '@dirupt/adonis-lucid-filter'
import type { DateTime } from 'luxon'
import AuthenticationAudit from './authentication_audit.ts'
import FaithCommunity from './faith_community.ts'
import UserFilter from './filters/user_filter.ts'
import MediaAsset from './media_asset.ts'
import { AuthFinder } from './mixins/auth_finder.ts'
import { withEncryptedPii } from './mixins/with_encrypted_pii.ts'
import { WithPrimaryUuid } from './mixins/with_primary_uuid.ts'
import { WithTimestamps } from './mixins/with_timestamps.ts'
import UserActionAudit from './user_action_audit.ts'

const WithEncryptedUserPii = withEncryptedPii({
  entity: 'user',
  fields: ['email', 'pendingEmail', 'phoneNumber', 'birthDate'] as const,
  computeBlindIndexes: (instance) => {
    const email = instance.email
    if (
      typeof email === 'string' &&
      (instance.$isLocal || Object.hasOwn(instance.$dirty, 'email'))
    ) {
      instance.emailHash = new BlindIndex().email(email)
    }
  },
})

// TS2417: `verifyCredentials()` é sobrescrito de propósito com outra assinatura, só para
// recusar o uso (ver o método). O tipo original do mixin não é exportado.
// @ts-expect-error
export default class User extends compose(
  UserSchema,
  WithPrimaryUuid,
  WithTimestamps,
  WithEncryptedUserPii,
  AuthFinder,
  Filterable
) {
  static $filter = () => UserFilter

  declare role: UserRole
  declare gender: Gender
  declare membershipStatus: MembershipStatus
  declare lockedAt: DateTime | null
  declare lockCount: number

  static active = scope((query) => {
    query.where('membershipStatus', MembershipStatus.ACTIVE).whereNull('deletedAt')
  })

  static publicCard = scope((query: ModelQueryBuilderContract<typeof User>) => {
    query
      .select('users.id', 'username', 'fullName', 'role', 'profilePictureId')
      .preload('profilePicture', (picture) =>
        picture.select('id', 'status', 'provider', 'bucket', 'fileKey')
      )
  })

  static approvedMissionary = scope((query) => {
    query.where('role', UserRole.MISSIONARY).whereExists((missionary) => {
      missionary
        .from('missionaries')
        .whereColumn('missionaries.user_id', 'users.id')
        .where('missionaries.status', MissionaryStatus.APPROVED)
    })
  })

  @belongsTo(() => MediaAsset, { foreignKey: 'profilePictureId' })
  declare profilePicture: BelongsTo<typeof MediaAsset>

  @belongsTo(() => FaithCommunity, { foreignKey: 'faithCommunityId' })
  declare faithCommunity: BelongsTo<typeof FaithCommunity>

  @hasMany(() => AuthenticationAudit)
  declare authenticationAudits: HasMany<typeof AuthenticationAudit>

  @hasMany(() => UserActionAudit)
  declare userActionAudit: HasMany<typeof UserActionAudit>

  /**
   * Busca usuário pelo e-mail usando o índice cego HMAC-SHA256 (`email_hash`),
   * já que `users.email` fica cifrado em repouso (ADR-0046).
   */
  static async findByEmail(email: string): Promise<User | null> {
    return this.query().whereIn('email_hash', new BlindIndex().emailCandidates(email)).first()
  }

  static async findByEmailOrFail(email: string): Promise<User> {
    return this.query().whereIn('email_hash', new BlindIndex().emailCandidates(email)).firstOrFail()
  }

  /**
   * Sobrescreve `findForAuth` do mixin `AuthFinder` para consultar `email_hash`
   * (blind index com suporte a `PII_BLIND_INDEX_PREVIOUS_KEYS`) quando a coluna
   * de autenticação inclui `email`.
   */
  static async findForAuth(uids: string[], value: string): Promise<User | null> {
    const query = this.query()
    for (const uid of uids) {
      if (uid === 'email') {
        query.orWhereIn('email_hash', new BlindIndex().emailCandidates(value))
      } else {
        query.orWhere(uid, value)
      }
    }
    return query.limit(1).first()
  }

  /**
   * Desliga o `verifyCredentials()` do mixin `AuthFinder`: ele confere a senha sem
   * bloqueio por tentativas, sem a fila de senhas e sem auditoria.
   *
   * @throws {Error} Sempre: use `LoginService` ou `CurrentPasswordService`.
   */
  static verifyCredentials(): never {
    throw new Error('Use LoginService ou CurrentPasswordService para conferir senhas')
  }
}
