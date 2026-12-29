import type { UserRole } from '#enums/user/user_role'

/** O navegador de uma sessão: a prova do cookie e a chave que assina os pedidos. */
export type BrowserProof = {
  /** Vínculo com a prova do cookie (`browserBinding`). */
  binding: Buffer
  /** Impressão digital da chave do navegador (RFC 7638), 32 bytes. */
  browserKey: Buffer
}

/** Sessão nova a registrar no escritor. Horários em segundos UTC. */
export type NewWriterSession = BrowserProof & {
  userId: string
  familyId: string
  contextId: string
  role: UserRole
  /** Resumo do primeiro segredo de renovação (`refreshDigest`). */
  secretDigest: string
  loginAt: number
}

/** Segredo apresentado, com o navegador de quem o apresenta. */
export type PresentedSecret = BrowserProof & {
  userId: string
  familyId: string
  contextId: string
  generation: number
  secretDigest: string
}

/** O que passa a valer se a troca acontecer. */
export type RenewalCandidate = {
  secretDigest: string
  /** Cópia cifrada do segredo novo, para o caso de a resposta se perder. */
  capsule: string
  /** `jti` e `kid` do access: a reentrega assina exatamente o mesmo token. */
  accessTokenId: string
  accessKeyId: string
}

/** Tudo o que identifica uma troca; a cópia cifrada só abre se nada disso mudou. */
export type CapsuleLinks = BrowserProof & {
  userId: string
  familyId: string
  contextId: string
  writerEpoch: string
  /** Geração de onde a troca partiu. */
  generation: number
  /** Resumo do segredo que foi trocado. */
  previousDigest: string
  accessTokenId: string
}

/** Por que o escritor bloqueou a conta: segredo já usado ou pacote antigo. */
export type RefreshIncidentReason = 'REUSED' | 'STALE_CONTEXT'

/** Estado de uma sessão renovada. Horários em segundos UTC. */
export type RenewedState = {
  role: UserRole
  generation: number
  loginAt: number
  rotatedAt: number
  idleExpiresAt: number
  absoluteExpiresAt: number
}

/** Resposta do escritor a uma renovação. */
export type RenewalOutcome =
  | ({ kind: 'rotated' } & RenewedState)
  /** A troca já tinha acontecido, há menos de 30 s: vale o que ela gravou. */
  | ({ kind: 'recovered' } & RenewedState & RenewalCandidate)
  | { kind: 'incident'; reason: RefreshIncidentReason; incidentId: string }
  /** O access ainda vale por mais tempo do que a antecedência aceita. */
  | { kind: 'early' }
  /** Conta com um incidente ainda não concluído. */
  | { kind: 'held' }
  /** Sessão ausente, vencida ou de outro navegador: não diz qual, nem bloqueia a conta. */
  | { kind: 'ended' }
  /** A troca aconteceu e já não pode ser entregue: só esta sessão precisa entrar de novo. */
  | { kind: 'unrecoverable' }

/** Em que estado está um segredo, sem mudar nada. */
export type SecretStatus = 'current' | 'recoverable' | 'old' | 'held' | 'ended'

/** Bloqueio que um incidente deixou no escritor. */
export type AccountHold = { incidentId: string; userId: string }

/** Quem faz o pedido, provado pelo access token e pela prova do navegador. */
export type Principal = Readonly<{
  id: string
  /** Impressão digital da chave do navegador que entrou. */
  browserKey: Buffer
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
export type AccessTokenSubject = BrowserProof & {
  userId: string
  role: UserRole
  familyId: string
  contextId: string
  loginAt: number
  idleExpiresAt: number
  absoluteExpiresAt: number
}

/** `jti` e `kid` de um access token: com eles, assinar de novo dá o mesmo token. */
export type AccessTokenIdentity = Pick<RenewalCandidate, 'accessTokenId' | 'accessKeyId'>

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
export type RefreshInput = BrowserProof & {
  userId: string
  familyId: string
  contextId: string
  /** Época em que o pacote foi emitido; outra época não renova mais. */
  writerEpoch: string
  generation: number
  refreshToken: string
}
