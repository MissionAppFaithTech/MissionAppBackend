import { passwordWork } from '#services/auth/password_work'
import { PreparedPassword } from '#services/auth/prepared_password'
import type { PasswordFlow } from '#types/services/auth/password_work'
import hash from '@adonisjs/core/services/hash'

/**
 * Único lugar que calcula Argon2id. Tudo passa pela fila do processo
 * (`passwordWork`, ADR-0047) e deve ser chamado **fora** de transações, para
 * que a espera não segure uma conexão com o banco.
 */
export class PasswordHasherService {
  /**
   * Calcula o hash de uma senha nova.
   *
   * @param flow Fluxo que ocupa o lugar na fila.
   * @param plain Senha em texto claro, já validada.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns Senha pronta para gravar.
   * @throws {AuthBusyException} Fila cheia, prazo vencido ou pedido cancelado.
   * @example
   * const prepared = await new PasswordHasherService().prepare('signup', password, signal)
   * await User.create({ ...data, passwordHash: prepared.asColumn() })
   */
  async prepare(
    flow: PasswordFlow,
    plain: string,
    signal?: AbortSignal
  ): Promise<PreparedPassword> {
    const value = await passwordWork.run(flow, () => hash.use('argon').make(plain), signal)
    return new PreparedPassword(value)
  }

  /**
   * Confere uma senha. Sem hash guardado (conta inexistente), calcula um hash
   * descartável: a resposta demora o mesmo e não revela se a conta existe.
   *
   * @param flow Fluxo que ocupa o lugar na fila.
   * @param stored Hash da conta, ou `null` se ela não existe.
   * @param plain Senha informada.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns `true` só quando a senha confere.
   * @throws {AuthBusyException} Fila cheia, prazo vencido ou pedido cancelado.
   */
  async matches(
    flow: PasswordFlow,
    stored: string | null,
    plain: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (stored !== null) {
      return passwordWork.run(flow, () => hash.use('argon').verify(stored, plain), signal)
    }
    await this.prepare(flow, plain, signal)
    return false
  }
}
