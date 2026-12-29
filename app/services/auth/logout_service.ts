import { WEB_CHANNEL } from '#constants/auth_session'
import { SessionRevocationReason } from '#enums/auth/session_revocation_reason'
import SessionEndedException from '#exceptions/auth/session_ended_exception'
import AuthSession from '#models/auth_session'
import User from '#models/user'
import { sessionEngine } from '#services/auth/session/session_engine'
import type { BrowserProof } from '#types/services/auth/session'
import { equalBytes } from '#utils/session_secret'
import db from '@adonisjs/lucid/services/db'

type LogoutInput = BrowserProof & { familyId: string; contextId: string }

/**
 * Saída de uma sessão (ADR-0049). A prova e a chave do navegador bastam: sair funciona
 * com o acesso vencido e nunca renova nada.
 */
export class LogoutService {
  /**
   * @param input Sessão, contexto e navegador que assinou o pedido.
   * @returns Nada; repetir sobre uma sessão já encerrada não muda nada.
   * @throws {SessionEndedException} Sessão desconhecida ou de outro navegador, sem distinção.
   * @throws {AuthUnavailableException} O escritor não confirmou: a sessão continua aberta.
   * @example
   * await new LogoutService().execute({ familyId, contextId, binding, browserKey })
   */
  async execute({ familyId, contextId, binding, browserKey }: LogoutInput): Promise<void> {
    const session = await AuthSession.query()
      .where({ id: familyId, contextId, channel: WEB_CHANNEL })
      .first()
    if (
      !session ||
      !equalBytes(session.proofHash, binding) ||
      !equalBytes(session.browserJkt, browserKey)
    ) {
      throw new SessionEndedException()
    }

    const { sessions } = await sessionEngine()
    await db.transaction(async (trx) => {
      // NOTE: a conta antes da sessão, a mesma ordem das demais mudanças
      await User.query({ client: trx }).select('id').where('id', session.userId).forUpdate()
      await sessions.end(session.userId, { reason: SessionRevocationReason.LOGOUT, familyId }, trx)
    })
  }
}
