import type { UserRole } from '#enums/user/user_role'

/** Sessão nova a registrar no escritor. Horários em segundos UTC. */
export type NewWriterSession = {
  userId: string
  familyId: string
  contextId: string
  role: UserRole
  /** Resumo do primeiro segredo de renovação (`refreshDigest`). */
  secretDigest: string
  /** Vínculo com o navegador (`browserBinding`). */
  binding: Buffer
  loginAt: number
}

/** Segredo apresentado para renovar, com o vínculo de quem o apresenta. */
export type RotationRequest = {
  userId: string
  familyId: string
  contextId: string
  binding: Buffer
  generation: number
  secretDigest: string
  nextSecretDigest: string
}

/** Por que o escritor bloqueou a conta: segredo já usado, pacote antigo ou estado incoerente. */
export type RefreshIncidentReason = 'REUSED' | 'STALE_CONTEXT' | 'CONFLICT'

/** Resposta do escritor a uma renovação. Horários em segundos UTC. */
export type RotationOutcome =
  | {
      kind: 'rotated'
      role: UserRole
      generation: number
      loginAt: number
      rotatedAt: number
      idleExpiresAt: number
      absoluteExpiresAt: number
    }
  | { kind: 'incident'; reason: RefreshIncidentReason; incidentId: string }
  /** Conta com um incidente ainda não concluído. */
  | { kind: 'held' }
  /** Sessão ausente, vencida ou de outro navegador: não diz qual, nem bloqueia a conta. */
  | { kind: 'ended' }

/** Bloqueio que um incidente deixou no escritor. */
export type AccountHold = { incidentId: string; userId: string }

/** Quem faz o pedido, provado pelo access token e pela prova do navegador. */
export type Principal = Readonly<{
  id: string
  role: UserRole
  familyId: string
  contextId: string
  writerEpoch: string
  /** Vencimento do access token, em segundos UTC. */
  accessExpiresAt: number
}>

/** O mínimo para personalizar uma leitura, sem carregar a conta. */
export type Reader = Pick<Principal, 'id' | 'role'>

/** Dados que o access token carrega; nenhum é pessoal ou serve de credencial. */
export type AccessTokenSubject = {
  userId: string
  role: UserRole
  familyId: string
  contextId: string
  binding: Buffer
  loginAt: number
  idleExpiresAt: number
  absoluteExpiresAt: number
}

/** Por que um access token não vale: venceu, é de outra tela, ou não é um token desta API. */
export type AccessTokenRejection = 'expired' | 'context_changed' | 'invalid'

/** Sessão entregue ao site. Horários em segundos UTC. */
export type IssuedSession = {
  accessToken: string
  refreshToken: string
  session: {
    writerEpoch: string
    sub: string
    fid: string
    contextId: string
    role: UserRole
    generation: number
    loginAt: number
    accessExpiresAt: number
    idleExpiresAt: number
    absoluteExpiresAt: number
  }
}

/** Pedido de renovação já autenticado como vindo do site. */
export type RefreshInput = {
  userId: string
  familyId: string
  contextId: string
  /** Época em que o pacote foi emitido; outra época não renova mais. */
  writerEpoch: string
  binding: Buffer
  generation: number
  refreshToken: string
}
