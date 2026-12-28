import { WEB_CHANNEL } from '#constants/auth_session'
import AuthorityUnavailableException from '#exceptions/auth/authority_unavailable_exception'
import SessionEndedException from '#exceptions/auth/session_ended_exception'
import type { Principal } from '#types/services/auth/session'
import { equalBytes } from '#utils/session_secret'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Sessão aberta, conta ativa, papel atual e, para o missionário, cadastro aprovado. */
const CONFIRM_SESSION_SQL = `
  SELECT s.proof_hash
  FROM auth_sessions AS s
  JOIN users AS u ON u.id = s.user_id
  WHERE s.user_id = :userId AND s.id = :familyId
    AND s.context_id = :contextId AND s.channel = :channel
    AND s.writer_epoch = :writerEpoch AND s.revoked_at IS NULL
    AND s.expires_at > clock_timestamp()
    AND to_timestamp(:accessExpiresAt::double precision) > clock_timestamp()
    AND to_timestamp(:accessExpiresAt::double precision) <= s.expires_at
    AND u.deleted_at IS NULL AND u.membership_status = 'ACTIVE'
    AND u.role = :role
    AND (u.role <> 'MISSIONARY' OR EXISTS (
      SELECT 1 FROM missionaries AS m
      WHERE m.user_id = u.id AND m.status = 'APPROVED'
    ))`

/**
 * Autorização das rotas privadas (ADR-0049): uma consulta ao PostgreSQL diz se a
 * sessão, a conta e o papel ainda valem. Nunca consulta o Dragonfly nem um cache, e
 * sem resposta do banco a rota falha em vez de confiar no token.
 */
export class SessionAuthority {
  /**
   * @param principal Quem o access token diz ser.
   * @param binding Vínculo do navegador que fez o pedido.
   * @throws {SessionEndedException} Sessão, conta ou papel já não valem.
   * @throws {AuthorityUnavailableException} O banco não respondeu.
   * @example
   * await authority.confirm(principal, binding)
   */
  async confirm(principal: Principal, binding: Buffer): Promise<void> {
    await this.#confirmWith(db.connection(), principal, binding)
  }

  /**
   * Repete a confirmação dentro da transação de uma escrita. Uma revogação simultânea
   * ou vem antes, e impede a escrita, ou espera o commit dela.
   *
   * @param principal Quem o access token diz ser.
   * @param binding Vínculo do navegador que fez o pedido.
   * @param trx Transação da escrita, antes de travar qualquer outra linha.
   * @throws {SessionEndedException} Sessão, conta ou papel já não valem.
   * @throws {AuthorityUnavailableException} O banco não respondeu.
   * @example
   * await authority.confirmWithin(principal, binding, trx)
   */
  async confirmWithin(
    principal: Principal,
    binding: Buffer,
    trx: TransactionClientContract
  ): Promise<void> {
    // NOTE: a trava mais leve que ainda conflita com o FOR UPDATE da revogação; duas
    // escritas da mesma pessoa não esperam uma pela outra
    await this.#guarded(async () => {
      await trx.rawQuery('SELECT id FROM users WHERE id = ? FOR KEY SHARE', [principal.id])
      await trx.rawQuery('SELECT id FROM auth_sessions WHERE id = ? FOR KEY SHARE', [
        principal.familyId,
      ])
    })
    await this.#confirmWith(trx, principal, binding)
  }

  async #confirmWith(
    client: QueryClientContract,
    principal: Principal,
    binding: Buffer
  ): Promise<void> {
    const { rows } = await this.#guarded(() =>
      client.rawQuery<{ rows: { proof_hash: Buffer }[] }>(CONFIRM_SESSION_SQL, {
        userId: principal.id,
        familyId: principal.familyId,
        contextId: principal.contextId,
        channel: WEB_CHANNEL,
        writerEpoch: principal.writerEpoch,
        accessExpiresAt: principal.accessExpiresAt,
        role: principal.role,
      })
    )
    const [session] = rows
    if (!equalBytes(session?.proof_hash, binding)) throw new SessionEndedException()
  }

  async #guarded<T>(query: () => Promise<T>): Promise<T> {
    try {
      return await query()
    } catch (error) {
      logger.error({ err: error, event: 'session_authority_unavailable' }, 'session not confirmed')
      throw new AuthorityUnavailableException()
    }
  }
}
