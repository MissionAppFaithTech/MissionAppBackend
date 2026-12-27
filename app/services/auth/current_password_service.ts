import type User from '#models/user'
import { PasswordHasherService } from '#services/auth/password_hasher_service'
import { fieldValidationError } from '#utils/field_validation_error'

/** Confirmação da senha atual, exigida antes de uma operação sensível. */
export class CurrentPasswordService {
  /**
   * @param user Usuário autenticado.
   * @param plain Senha informada em `currentPassword`.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @throws {errors.E_VALIDATION_ERROR} Senha incorreta (campo `currentPassword`).
   * @throws {AuthBusyException} Fila de cálculo cheia ou pedido cancelado.
   * @example
   * await new CurrentPasswordService().confirm(user, currentPassword, signal)
   */
  async confirm(user: User, plain: string, signal?: AbortSignal): Promise<void> {
    const valid = await new PasswordHasherService().matches(
      'sensitive',
      user.passwordHash,
      plain,
      signal
    )
    if (!valid) {
      throw fieldValidationError(
        'currentPassword',
        'current_password',
        'The current password is incorrect'
      )
    }
  }
}
