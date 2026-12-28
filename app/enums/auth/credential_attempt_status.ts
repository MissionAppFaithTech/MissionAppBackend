/** Situação de uma conferência de senha, no login ou na confirmação de uma ação. */
export enum CredentialAttemptStatus {
  PENDING = 'PENDING',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  /** Não conta: a senha não chegou a ser conferida, ou a conta mudou no meio do caminho. */
  CANCELLED = 'CANCELLED',
}
