/** Quem pede o cálculo; cada fluxo tem lugares próprios na fila. */
export type PasswordFlow = 'login' | 'signup' | 'sensitive'

export type PasswordWorkLimits = {
  /** Cálculos simultâneos no processo. */
  concurrency: number
  /** Espera máxima por uma vaga; quem já começou não expira. */
  maxWaitMs: number
  /** Lugares por fluxo, somando execução e espera. */
  flows: Record<PasswordFlow, number>
}

/** Ocupação atual da fila. */
export type PasswordWorkSnapshot = { running: number; waiting: number }
