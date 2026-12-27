import type { PasswordWorkLimits } from '#types/services/auth/password_work'

/**
 * Capacidade de cálculo de senhas por processo (ADR-0047). Cada cálculo
 * Argon2id usa 64 MiB (`config/hash.ts`): 4 juntos somam 256 MiB. A soma de
 * `flows` é o total de lugares (4 em execução e 40 em espera).
 */
export const PASSWORD_WORK_LIMITS = {
  concurrency: 4,
  maxWaitMs: 2_000,
  flows: { login: 18, signup: 18, sensitive: 8 },
} as const satisfies PasswordWorkLimits
