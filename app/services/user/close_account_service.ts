import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import { sessionEngine } from '#services/auth/session/session_engine'
import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { AccountClosure } from '#enums/user/account_closure'
import { UserRole } from '#enums/user/user_role'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import MediaAssetsDiscarded from '#events/media_asset/media_assets_discarded'
import AccountClosed from '#events/user/account_closed'
import AccountClosureForbiddenException from '#exceptions/user/account_closure_forbidden_exception'
import MediaAsset from '#models/media_asset'
import User from '#models/user'
import UserActionAudit from '#models/user_action_audit'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { IdentityChangeService } from '#services/auth/identity_change_service'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { CounterBufferService } from '#services/shared/counter/counter_buffer_service'
import type { CounterDelta } from '#types/services/shared/counter_buffer'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'

type CloseAccountPayload = {
  currentPassword: string
}

type CloseAccountContext = {
  ipAddress: string | null
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}

/** Só o titular missionário ou apoiador encerra a própria conta. */
function assertClosable(role: UserRole): void {
  if (role !== UserRole.MISSIONARY && role !== UserRole.SUPPORTER) {
    throw new AccountClosureForbiddenException(
      'Somente contas de missionário ou apoiador podem ser encerradas pelo titular'
    )
  }
}

/**
 * Encerramento de conta pelo próprio titular (RF 15.5), mediante a senha
 * atual. Missionário é desativado (exclusão lógica): some de tudo que é
 * público, mas mantém seguidores, e-mail e username para uma reativação por
 * administradores. Apoiador é excluído de fato: as FKs apagam sessões,
 * seguidas, curtidas e comentários e desvinculam catálogos, auditorias e
 * arquivos; os arquivos enviados por ele são descartados do storage.
 */
export class CloseAccountService {
  constructor(private counters = new CounterBufferService()) {}

  /**
   * @param actor Usuário autenticado que pede o encerramento.
   * @param payload Senha atual em texto plano.
   * @param context IP de origem, gravado na auditoria.
   * @returns `DEACTIVATED` (missionário) ou `DELETED` (apoiador).
   * @throws {AccountClosureForbiddenException} Papel diferente de missionário e apoiador.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual incorreta (campo `currentPassword`).
   * @example
   * const closure = await new CloseAccountService().execute(user, { currentPassword }, { ipAddress })
   */
  async execute(
    actor: User,
    payload: CloseAccountPayload,
    context: CloseAccountContext
  ): Promise<AccountClosure> {
    // Recusa cedo pelo papel autenticado, antes de qualquer lock ou senha.
    assertClosable(actor.role)

    const proof = await new CurrentPasswordService().confirm(
      actor,
      payload.currentPassword,
      context.signal
    )

    const { closure, role, discarded } = await this.counters.withCompensatedDeltas((record) =>
      authorizedTransaction(
        actor,
        async (trx) => {
          // NOTE: tranca a linha de `users` primeiro para barrar novos `INSERT`
          // concorrentes em `followers`/`likes` (FK `FOR KEY SHARE`); depois a
          // exclusão com `RETURNING` captura o conjunto exato de vínculos removidos.
          const user = await this.lock(actor.id, trx)
          // O papel vale como está na linha bloqueada: uma conversão concorrente de
          // apoiador para missionário não pode levar à exclusão definitiva.
          assertClosable(user.role)
          CurrentPasswordService.assertCurrent(proof, user)

          return user.role === UserRole.MISSIONARY
            ? { closure: await this.deactivate(user, context, trx), role: user.role, discarded: [] }
            : { ...(await this.delete(user, context, trx, record)), role: user.role }
        },
        { changesAccount: true }
      )
    )

    if (discarded.length > 0) {
      await MediaAssetsDiscarded.dispatch(discarded)
    }

    await AccountClosed.dispatch(actor.id, role, closure)

    return closure
  }

  private async deactivate(
    user: User,
    context: CloseAccountContext,
    trx: TransactionClientContract
  ): Promise<AccountClosure> {
    user.deletedAt = DateTime.now()
    await this.audit(
      SystemAction.ACCOUNT_INACTIVATED,
      user,
      AccountClosure.DEACTIVATED,
      context,
      trx
    )
    // Inclui o link de redefinição já enviado, que não pode reabrir a conta
    await new IdentityChangeService().endAccess(user, trx)

    return AccountClosure.DEACTIVATED
  }

  private async delete(
    user: User,
    context: CloseAccountContext,
    trx: TransactionClientContract,
    recordDeltas: (deltas: CounterDelta[]) => Promise<void>
  ): Promise<{ closure: AccountClosure; discarded: string[] }> {
    await this.audit(SystemAction.ACCOUNT_DELETED, user, AccountClosure.DELETED, context, trx)
    await new SecurityNotificationsService().cancelPending(
      user.id,
      SecurityNotificationType.PASSWORD_RESET_REQUESTED,
      trx
    )

    // NOTE: remove `followers` e `likes` explicitamente com `RETURNING` em vez
    // de esperar pelo `ON DELETE CASCADE`, para gravar no buffer de contadores
    // (ADR-0044) exatamente os vínculos eliminados por esta transação.
    const deletedFollows = await trx.rawQuery<{ rows: { following_id: string }[] }>(
      'DELETE FROM followers WHERE follower_id = ? RETURNING following_id',
      [user.id]
    )
    const deletedLikes = await trx.rawQuery<{ rows: { post_id: string }[] }>(
      'DELETE FROM likes WHERE user_id = ? RETURNING post_id',
      [user.id]
    )

    const assets = await MediaAsset.query({ client: trx })
      .where('uploadedByUserId', user.id)
      .select('id')
    const assetIds = new Set(assets.map((asset) => asset.id))
    if (user.profilePictureId) assetIds.add(user.profilePictureId)

    // As linhas somem com a conta; o que precisa sair são as chaves de renovação
    const { sessions } = await sessionEngine()
    await sessions.end(user.id, { reason: SessionRevocationReason.IDENTITY_CHANGED }, trx)
    await user.delete()

    const deltas: CounterDelta[] = [
      ...deletedFollows.rows.map(({ following_id }): CounterDelta => ({
        target: 'userFollowers',
        id: following_id,
        delta: -1,
      })),
      ...deletedLikes.rows.map(({ post_id }): CounterDelta => ({
        target: 'postLikes',
        id: post_id,
        delta: -1,
      })),
    ]
    await recordDeltas(deltas)

    return { closure: AccountClosure.DELETED, discarded: [...assetIds] }
  }

  private lock(userId: string, trx: TransactionClientContract): Promise<User> {
    return User.query({ client: trx }).where('id', userId).forUpdate().firstOrFail()
  }

  /**
   * Na exclusão, `actor_id`/`target_id` viram null pela FK (SET NULL): o
   * registro fica sem dado pessoal, só com o papel e o tipo de encerramento.
   */
  private async audit(
    actionType: SystemAction,
    user: User,
    closure: AccountClosure,
    context: CloseAccountContext,
    trx: TransactionClientContract
  ): Promise<void> {
    await UserActionAudit.create(
      {
        actionType,
        actorId: user.id,
        targetId: user.id,
        ipAddress: context.ipAddress,
        metadata: { closure, role: user.role },
      },
      { client: trx }
    )
  }
}
