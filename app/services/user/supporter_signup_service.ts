import { MembershipStatus } from '#enums/user/membership_status'
import User from '#models/user'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { sessionEngine } from '#services/auth/session/session_engine'
import type { IssuedSession } from '#types/services/auth/session'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

type SupporterSignupPayload = Pick<User, 'fullName' | 'username' | 'gender' | 'email'> & {
  phoneNumber?: string
  password: string
}

type SupporterSignupContext = {
  /** Vínculo com o navegador que se cadastra (`browserBindingOrFail`). */
  binding: Buffer
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}

/** Cadastro de apoiador, que usa o app assim que se cadastra (ADR-0048). */
export class SupporterSignupService {
  /**
   * Cria a conta e a primeira sessão na mesma transação: sem a sessão, a conta não
   * fica criada e a pessoa pode tentar de novo com o mesmo e-mail.
   *
   * @param payload Dados validados do cadastro.
   * @param context Vínculo do navegador e cancelamento.
   * @returns A conta e a sessão nova.
   * @throws {AuthBusyException} Fila de senhas cheia.
   * @throws {AuthUnavailableException} Escritor das sessões fora do ar.
   * @example
   * const { user, issued } = await new SupporterSignupService().execute(payload, { binding })
   */
  async execute(
    payload: SupporterSignupPayload,
    { binding, signal }: SupporterSignupContext
  ): Promise<{ user: User; issued: IssuedSession }> {
    const { sessions } = await sessionEngine()
    const prepared = await new PasswordHasherService().prepare('signup', payload.password, signal)

    return db.transaction(async (trx) => {
      const user = await User.create(
        {
          fullName: payload.fullName,
          username: payload.username,
          phoneNumber: payload.phoneNumber,
          gender: payload.gender,
          email: payload.email,
          passwordHash: prepared.asColumn(),
          membershipStatus: MembershipStatus.ACTIVE,
          activedAt: DateTime.now(),
        },
        { client: trx }
      )
      // NOTE: `create` não relê os defaults do banco (`role`, `biography`...), e a sessão
      // e a resposta precisam deles
      await user.refresh()
      return { user, issued: await sessions.open(user, binding, trx) }
    })
  }
}
