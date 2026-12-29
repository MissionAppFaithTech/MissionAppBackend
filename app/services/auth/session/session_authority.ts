import { WEB_CHANNEL } from '#constants/auth_session'
import AuthorityUnavailableException from '#exceptions/auth/authority_unavailable_exception'
import SessionEndedException from '#exceptions/auth/session_ended_exception'
import User from '#models/user'
import type { Principal } from '#types/services/auth/session'
import { equalBytes } from '#utils/session_secret'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Sessão aberta, conta ativa, papel atual e, para o missionário, cadastro aprovado. */
const SESSION_IS_VALID = `
  users.id = :userId AND s.id = :familyId
  AND s.context_id = :contextId AND s.channel = :channel
  AND s.browser_jkt = :browserKey
  AND s.writer_epoch = :writerEpoch AND s.revoked_at IS NULL
  AND s.expires_at > clock_timestamp()
  AND to_timestamp(:accessExpiresAt::double precision) > clock_timestamp()
  AND to_timestamp(:accessExpiresAt::double precision) <= s.expires_at
  AND users.deleted_at IS NULL AND users.membership_status = 'ACTIVE'
  AND users.role = :role
  AND (users.role <> 'MISSIONARY' OR EXISTS (
    SELECT 1 FROM missionaries AS m
    WHERE m.user_id = users.id AND m.status = 'APPROVED'
  ))`

const bindingsOf = (principal: Principal) => ({
  userId: principal.id,
  familyId: principal.familyId,
  contextId: principal.contextId,
  channel: WEB_CHANNEL,
  browserKey: principal.browserKey,
  writerEpoch: principal.writerEpoch,
  accessExpiresAt: principal.accessExpiresAt,
  role: principal.role,
})

/**
 * Autorização das rotas privadas (ADR-0049): uma consulta ao PostgreSQL diz se a
 * sessão, a conta e o papel ainda valem. Nunca consulta o Dragonfly nem um cache, e
 * sem resposta do banco a rota falha em vez de confiar no token.
 */
export class SessionAuthority {
  /**
   * Confirma a sessão e carrega a conta na mesma consulta.
   *
   * @param principal Quem o access token diz ser.
   * @param binding Vínculo do navegador que fez o pedido.
   * @returns A conta, como está agora.
   * @throws {SessionEndedException} Sessão, conta ou papel já não valem.
   * @throws {AuthorityUnavailableException} O banco não respondeu.
   * @example
   * const user = await authority.confirm(principal, binding)
   */
  async confirm(principal: Principal, binding: Buffer): Promise<User> {
    const user = await this.#guarded(() =>
      User.query()
        .joinRaw('JOIN auth_sessions AS s ON s.user_id = users.id')
        .select('users.*', 's.proof_hash')
        .whereRaw(SESSION_IS_VALID, bindingsOf(principal))
        .first()
    )
    if (!user || !equalBytes(user.$extras.proof_hash, binding)) throw new SessionEndedException()
    return user
  }

  /**
   * Repete a confirmação dentro da transação de uma escrita. Uma revogação simultânea
   * ou vem antes, e impede a escrita, ou espera o commit dela.
   *
   * @param principal Quem o access token diz ser.
   * @param binding Vínculo do navegador que fez o pedido.
   * @param trx Transação da escrita, antes de travar qualquer outra linha.
   * @param options.changesAccount A escrita também altera a linha da conta: trava-a
   *                               inteira, para duas delas não esperarem uma pela outra.
   * @throws {SessionEndedException} Sessão, conta ou papel já não valem.
   * @throws {AuthorityUnavailableException} O banco não respondeu.
   * @example
   * await authority.confirmWithin(principal, binding, trx)
   */
  async confirmWithin(
    principal: Principal,
    binding: Buffer,
    trx: TransactionClientContract,
    { changesAccount = false }: { changesAccount?: boolean } = {}
  ): Promise<void> {
    // NOTE: a trava mais leve que ainda conflita com o FOR UPDATE da revogação; duas
    // escritas da mesma pessoa não esperam uma pela outra
    const accountLock = changesAccount ? 'FOR UPDATE' : 'FOR KEY SHARE'
    const { rows } = await this.#guarded(async () => {
      await trx.rawQuery(`SELECT id FROM users WHERE id = ? ${accountLock}`, [principal.id])
      await trx.rawQuery('SELECT id FROM auth_sessions WHERE id = ? FOR KEY SHARE', [
        principal.familyId,
      ])
      return trx.rawQuery<{ rows: { proof_hash: Buffer }[] }>(
        `SELECT s.proof_hash FROM users JOIN auth_sessions AS s ON s.user_id = users.id
         WHERE ${SESSION_IS_VALID}`,
        bindingsOf(principal)
      )
    })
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
