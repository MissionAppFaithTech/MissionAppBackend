import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { UserRole } from '#enums/user/user_role'
import CannotFollowSelfException from '#exceptions/user/cannot_follow_self_exception'
import FollowForbiddenException from '#exceptions/user/follow_forbidden_exception'
import UserNotFoundException from '#exceptions/user/user_not_found_exception'
import Follower from '#models/follower'
import User from '#models/user'
import {
  CounterBufferService,
  withPendingDelta,
} from '#services/shared/counter/counter_buffer_service'
import type { FollowState } from '#types/services/user/follow'
import { v7 as uuidv7 } from 'uuid'

const CAN_FOLLOW = new Set<string>([UserRole.MISSIONARY, UserRole.SUPPORTER])

/**
 * Rede de conexões (RF 4.4.1, RF 5.2): apoiadores e
 * missionários seguem missionários públicos; ninguém segue apoiadores, ADMIN
 * não segue perfis e ninguém segue a si mesmo.
 *
 * A relação é gravada direto no PostgreSQL de forma idempotente; os contadores
 * `users.followers_count`/`following_count` acumulam deltas atomicamente no
 * Dragonfly e são aplicados em lote pelo job de flush (ADR-0044).
 */
export class FollowsService {
  #counters = new CounterBufferService()

  /**
   * Estado atual do vínculo para quem está visualizando um perfil público.
   *
   * @param actor Usuário autenticado.
   * @param targetId Id do missionário alvo.
   * @returns Se o ator segue o alvo e o total de seguidores (com overlay pendente).
   * @throws {UserNotFoundException} Alvo inexistente ou não é um missionário público.
   */
  async state(actor: User, targetId: string): Promise<FollowState> {
    const target = await this.findFollowable(targetId)
    const row = await Follower.query()
      .where('followerId', actor.id)
      .where('followingId', target.id)
      .first()

    return {
      following: row !== null,
      followersCount: await this.freshFollowersCount(target.id),
    }
  }

  /**
   * Segue um missionário público. Repetir não cria duplicata nem soma dois deltas.
   *
   * @param actor Usuário autenticado (apoiador ou missionário).
   * @param targetId Id do missionário alvo.
   * @returns Estado resultante com o contador atualizado.
   * @throws {FollowForbiddenException} Ator é ADMIN.
   * @throws {CannotFollowSelfException} Ator tentou seguir a si mesmo.
   * @throws {UserNotFoundException} Alvo inexistente ou não é um missionário público.
   */
  async follow(actor: User, targetId: string): Promise<FollowState> {
    if (!CAN_FOLLOW.has(actor.role)) {
      throw new FollowForbiddenException('Somente apoiadores e missionários podem seguir perfis')
    }

    if (actor.id === targetId) {
      throw new CannotFollowSelfException()
    }

    const target = await this.findFollowable(targetId)

    await this.#counters.withCompensatedDeltas(async (record) => {
      await authorizedTransaction(actor, async (trx) => {
        const inserted = await trx
          .knexQuery()
          .table('followers')
          .insert({
            id: uuidv7(),
            follower_id: actor.id,
            following_id: target.id,
            created_at: new Date(),
          })
          .onConflict(['follower_id', 'following_id'])
          .ignore()
          .returning('id')

        if (inserted.length > 0) {
          // NOTE: batch Lua atômico gravado antes do commit (ADR-0044) e
          // compensado automaticamente se o commit falhar
          await record(
            [
              { target: 'userFollowers', id: target.id, delta: 1 },
              { target: 'userFollowing', id: actor.id, delta: 1 },
            ],
            trx
          )
        }
      })
    })

    return {
      following: true,
      followersCount: await this.freshFollowersCount(target.id),
    }
  }

  /**
   * Deixa de seguir um missionário. Aceita alvo desativado/suspenso para que o
   * usuário nunca fique preso seguindo um perfil indisponível; alvo inexistente
   * ou não-missionário responde 404.
   *
   * @param actor Usuário autenticado.
   * @param targetId Id do missionário alvo.
   * @returns Estado resultante (`following: false`) com o contador atualizado.
   * @throws {CannotFollowSelfException} Ator tentou deixar de seguir a si mesmo.
   * @throws {UserNotFoundException} Alvo inexistente ou não é missionário.
   */
  async unfollow(actor: User, targetId: string): Promise<FollowState> {
    if (actor.id === targetId) {
      throw new CannotFollowSelfException()
    }

    const target = await User.query()
      .where('id', targetId)
      .where('role', UserRole.MISSIONARY)
      .first()

    if (!target) {
      throw new UserNotFoundException()
    }

    await this.#counters.withCompensatedDeltas(async (record) => {
      await authorizedTransaction(actor, async (trx) => {
        const deleted = await trx
          .knexQuery()
          .from('followers')
          .where('follower_id', actor.id)
          .where('following_id', target.id)
          .delete()
          .returning('id')

        if (deleted.length > 0) {
          await record(
            [
              { target: 'userFollowers', id: target.id, delta: -1 },
              { target: 'userFollowing', id: actor.id, delta: -1 },
            ],
            trx
          )
        }
      })
    })

    return {
      following: false,
      followersCount: await this.freshFollowersCount(target.id),
    }
  }

  /**
   * Mesmo critério do perfil público (ADR-0036): missionário aprovado, conta
   * ativa e não removida.
   */
  private async findFollowable(targetId: string): Promise<User> {
    const target = await User.query()
      .where('id', targetId)
      .select('id')
      .apply((scopes) => {
        scopes.active()
        scopes.approvedMissionary()
      })
      .first()

    if (!target) {
      throw new UserNotFoundException()
    }

    return target
  }

  /**
   * Lê o overlay pendente antes de reler `followers_count` no banco: evita
   * subcontar logo após um clique caso um flush concorra com a leitura.
   */
  private async freshFollowersCount(userId: string): Promise<number> {
    const overlay = await this.#counters.pending('userFollowers', [userId])
    const row = await User.query().where('id', userId).select('followersCount').first()

    return withPendingDelta(row?.followersCount ?? 0, overlay, userId)
  }
}
