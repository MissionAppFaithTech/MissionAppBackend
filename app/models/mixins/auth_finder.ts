import { AUTH_UIDS } from '#constants/user'
import { PreparedPassword } from '#services/auth/prepared_password'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import type hash from '@adonisjs/core/services/hash'

/**
 * Hasher do hook `beforeSave` do mixin oficial. Só grava senha já preparada por
 * `PasswordHasherService`: calcular aqui seguraria a conexão da transação
 * durante a espera na fila (ADR-0047). Texto claro é erro de programação.
 */
const preparedOnlyHasher = {
  async make(value: unknown): Promise<string> {
    if (value instanceof PreparedPassword) return value.hash
    throw new Error('users.password_hash só aceita PreparedPassword (PasswordHasherService)')
  },
} as unknown as ReturnType<typeof hash.use>

/**
 * Mixin para adicionar helpers de autenticação
 */
export const AuthFinder = withAuthFinder(() => preparedOnlyHasher, {
  uids: [...AUTH_UIDS],
  passwordColumnName: 'passwordHash',
})
