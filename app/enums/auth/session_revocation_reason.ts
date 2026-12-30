/** Por que uma sessão foi encerrada (`auth_sessions.revocation_reason`). */
export enum SessionRevocationReason {
  LOGOUT = 'LOGOUT',
  LOGOUT_ALL = 'LOGOUT_ALL',
  /** Senha, e-mail, conversão ou encerramento da conta. */
  IDENTITY_CHANGED = 'IDENTITY_CHANGED',
  REFRESH_INCIDENT = 'REFRESH_INCIDENT',
  /** A resposta de uma renovação se perdeu e já não podia ser entregue. */
  RECOVERY_EXPIRED = 'RECOVERY_EXPIRED',
  /** O escritor perdeu os dados, e a época dele foi trocada. */
  EPOCH_ENDED = 'EPOCH_ENDED',
}
