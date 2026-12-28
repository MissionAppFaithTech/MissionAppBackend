/** Validade da reserva de um login: folga sobre a espera na fila de senhas (ADR-0047). */
export const LOGIN_ATTEMPT_TTL_SECONDS = 30

/** Confirmações erradas ou em andamento da senha atual, por conta, antes do 429 (ADR-0048). */
export const REAUTH_MAX_ATTEMPTS = 5

/** Janela em que as confirmações são contadas. */
export const REAUTH_WINDOW_MINUTES = 15

/** Depois disso, as duas tabelas de tentativas não têm mais uso. */
export const CREDENTIAL_ATTEMPT_RETENTION_HOURS = 24
