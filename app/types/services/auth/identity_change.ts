/** Origem de uma mudança na própria conta. */
export type IdentityChangeContext = {
  /** Gravado na auditoria. */
  ipAddress: string | null
  /** Cancelamento (`clientGoneSignal`). */
  signal?: AbortSignal
}
