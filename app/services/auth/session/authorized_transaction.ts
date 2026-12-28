import type User from '#models/user'
import { sessionEngine } from '#services/auth/session/session_engine'
import type { Principal } from '#types/services/auth/session'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

type ActorSession = { principal: Principal; binding: Buffer }

/** Sessão por trás de cada conta autenticada nesta requisição. */
const sessions = new WeakMap<User, ActorSession>()

/**
 * Liga a conta à sessão que a autenticou, para as gravações dela poderem confirmá-la.
 *
 * @param actor Conta devolvida pelo guard.
 * @param session Sessão e vínculo já confirmados.
 */
export function bindActor(actor: User, session: ActorSession): void {
  sessions.set(actor, session)
}

/**
 * Transação de uma gravação pedida por alguém (ADR-0049). Antes de qualquer efeito,
 * confirma de novo a sessão dele sob trava: uma saída, uma troca de senha ou uma
 * suspensão simultânea ou espera esta gravação, ou a impede.
 *
 * Um `actor` que não veio do guard (comando, worker, teste de serviço) não tem sessão
 * a confirmar.
 *
 * @param actor Conta autenticada que faz a gravação.
 * @param work Efeito, na transação já autorizada.
 * @param options.changesAccount O efeito também altera ou trava a linha da conta.
 * @returns O que `work` devolver.
 * @throws {SessionEndedException} A sessão deixou de valer: nada foi gravado.
 * @example
 * return authorizedTransaction(actor, (trx) => Post.create(data, { client: trx }))
 */
export function authorizedTransaction<T>(
  actor: User,
  work: (trx: TransactionClientContract) => Promise<T>,
  options: { changesAccount?: boolean } = {}
): Promise<T> {
  return db.transaction(async (trx) => {
    const session = sessions.get(actor)
    if (session) {
      const { authority } = await sessionEngine()
      await authority.confirmWithin(session.principal, session.binding, trx, options)
    }
    return work(trx)
  })
}
