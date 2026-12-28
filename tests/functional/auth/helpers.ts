import { randomBytes } from 'node:crypto'
import { Gender } from '#enums/user/gender'
import { MembershipStatus } from '#enums/user/membership_status'
import User from '#models/user'
import { PreparedPassword } from '#services/auth/prepared_password'
import hash from '@adonisjs/core/services/hash'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

/**
 * Senha aleatória gerada na execução (16 caracteres, dentro do limite de 8 a 32):
 * os testes nunca carregam senhas fixas no código.
 */
export function randomPassword(): string {
  return randomBytes(12).toString('base64url')
}

/**
 * Valor de `passwordHash` para criar usuários direto no banco. Calcula fora da
 * fila de senhas: vários testes criam dezenas de usuários ao mesmo tempo.
 */
export async function preparedPassword(password: string): Promise<string> {
  return new PreparedPassword(await hash.use('argon').make(password)).asColumn()
}

export async function createTestUser(overrides: Partial<{ email: string; password: string }> = {}) {
  const uniqueSuffix = uuidv7()
  const password = overrides.password ?? randomPassword()

  const user = await User.create({
    fullName: 'Test User',
    username: `test_${uniqueSuffix}`,
    phoneNumber: '+5511912345678',
    gender: Gender.MALE,
    email: overrides.email ?? `test_${uniqueSuffix}@example.com`,
    passwordHash: await preparedPassword(password),
    membershipStatus: MembershipStatus.ACTIVE,
    activedAt: DateTime.now(),
  })

  return { user, password }
}
