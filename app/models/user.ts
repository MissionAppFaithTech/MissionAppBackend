// fallow-ignore-file circular-dependency -- relacionamento Lucid com lazy loading via callback; ciclo inexistente em runtime
import { AUTH_UIDS } from '#constants/user'
import { UserSchema } from '#database/schema'
import { AuthenticationStatus } from '#enums/authentication_audit/authentication_status'
import { Gender } from '#enums/user/gender'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import LoginAttempted from '#events/auth/login_attempted'
import { assertAccountCanSignIn } from '#services/auth/account_access'
import { LoginAttemptService } from '#services/auth/login_attempt_service'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { errors } from '@adonisjs/auth'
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

// TS2417 nessa declaração: `verifyCredentials()` sobrescrito abaixo com
// assinatura concreta (`Promise<User>`), mas o mixin `AuthFinder`
// (`@adonisjs/auth/mixins/lucid`) declara o original como
// `verifyCredentials<T extends UserWithUserFinderClass>(this: T, ...): Promise<InstanceType<T>>`
// — genérico e polimórfico em `this`. `UserWithUserFinderClass` não é
// exportado pelo pacote, então não dá pra usar o tipo real como constraint
// aqui. JÁ TESTADO (2026-07): recriar esse tipo localmente (via
// `NormalizeConstructor` + shape estrutural equivalente) e usar como
// constraint genérico do override ATÉ elimina esse erro, mas troca 1
// diretiva bem localizada por 3-4 casts espalhados (`as User`, um por
// chamada ao `LoginAttemptService`) — porque `InstanceType<T>` genérico não
// carrega os campos concretos do `User` (lockedAt, lockCount etc, ausentes
// do shape genérico do mixin). Pior custo/benefício: mais superfície de
// cast, mais um tipo interno de terceiro duplicado localmente (drift
// silencioso se `@adonisjs/auth` mudar o shape). Mantendo `@ts-expect-error`
// — se o mixin algum dia exportar esse tipo ou aceitar override concreto,
// isso aqui vira erro "unused directive" e avisa sozinho.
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
   * Sobrescreve `verifyCredentials()` do mixin `AuthFinder` para impor
   * bloqueio por força bruta (`LoginAttemptService`) e passar o cálculo pela
   * fila de senhas (`PasswordHasherService`, ADR-0047), que também gasta o
   * mesmo tempo quando a conta não existe. Mantém o nome do método original de
   * propósito: é o único ponto de entrada de verificação de credenciais da
   * aplicação, então qualquer chamador já ganha as duas proteções.
   *
   * @param uid Email do usuário.
   * @param password Senha em texto plano.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns Usuário autenticado.
   * @throws {AccountLockedException} Conta bloqueada por excesso de tentativas.
   * @throws {errors.E_INVALID_CREDENTIALS} Credenciais inválidas.
   * @throws {AuthBusyException} Fila de senhas cheia: nada foi conferido nem contado.
   * @throws {AccountDeactivatedException} Senha certa, mas a conta foi desativada.
   * @throws {ApprovalPendingException} Senha certa, mas o cadastro ainda não foi aprovado.
   * @example
   * const user = await User.verifyCredentials(email, password)
   */
  static async verifyCredentials(
    uid: string,
    password: string,
    signal?: AbortSignal
  ): Promise<User> {
    const loginAttemptService = new LoginAttemptService()

    const user = await this.findForAuth([...AUTH_UIDS], uid)

    if (user) {
      try {
        await loginAttemptService.assertNotLocked(user)
      } catch (error) {
        await LoginAttempted.dispatch(user.id, AuthenticationStatus.BLOCKED)
        throw error
      }
    }

    const valid = await new PasswordHasherService().matches(
      'login',
      user?.passwordHash ?? null,
      password,
      signal
    )

    if (!user || !valid) {
      if (user) await loginAttemptService.recordFailure(user)

      await LoginAttempted.dispatch(
        user?.id ?? null,
        user ? AuthenticationStatus.INCORRECT_PASSWORD : AuthenticationStatus.USER_NOT_EXISTS
      )

      throw new errors.E_INVALID_CREDENTIALS('Invalid user credentials')
    }

    // NOTE: só depois da senha certa — com senha errada a resposta continua a
    // mesma de credenciais inválidas, sem revelar o estado da conta
    try {
      assertAccountCanSignIn(user)
    } catch (error) {
      await LoginAttempted.dispatch(user.id, AuthenticationStatus.BLOCKED)
      throw error
    }

    await loginAttemptService.recordSuccess(user)

    await LoginAttempted.dispatch(user.id, AuthenticationStatus.SUCCESS)

    return user
  }
}
