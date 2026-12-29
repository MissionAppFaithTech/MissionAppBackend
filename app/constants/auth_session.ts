import { UNIT_SECONDS } from '#constants/duration'

/** Validade do access token para todos os papéis (ADR-0049). */
export const ACCESS_TTL_SECONDS = 90 * UNIT_SECONDS.m
/** Sem renovar por este tempo, a sessão acaba. */
export const SESSION_IDLE_SECONDS = 7 * UNIT_SECONDS.d
/** Teto da sessão desde o login; nenhuma renovação passa dele. */
export const SESSION_ABSOLUTE_SECONDS = 90 * UNIT_SECONDS.d

/** Quanto antes do fim do access uma renovação é aceita. */
export const RENEWAL_WINDOW_SECONDS = 45
/** Por quanto tempo uma renovação cuja resposta se perdeu pode ser entregue de novo (ADR-0050). */
export const REFRESH_RECOVERY_MS = 30_000

/** Único canal que recebe sessão hoje: o site, pelo servidor do Next. */
export const WEB_CHANNEL = 'web'

/** De quanto em quanto tempo o servidor procura incidentes que uma queda interrompeu. */
export const REFRESH_INCIDENT_RECONCILE_INTERVAL_MS = 15_000

/** Resposta de uma mudança de senha ou e-mail: todas as sessões acabaram, inclusive esta. */
export const REAUTH_REQUIRED = { reauthRequired: true, reason: 'credentials_changed' } as const

/** Sessões vencidas apagadas do banco por lote. */
export const SESSION_PURGE_BATCH = 500

/** Sessões removidas do escritor por comando. */
export const WRITER_REMOVE_BATCH_SIZE = 64
