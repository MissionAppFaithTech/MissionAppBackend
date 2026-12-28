import { UNIT_SECONDS } from '#constants/duration'

/** Validade do access token para todos os papéis (ADR-0049). */
export const ACCESS_TTL_SECONDS = 90 * UNIT_SECONDS.m
/** Sem renovar por este tempo, a sessão acaba. */
export const SESSION_IDLE_SECONDS = 7 * UNIT_SECONDS.d
/** Teto da sessão desde o login; nenhuma renovação passa dele. */
export const SESSION_ABSOLUTE_SECONDS = 90 * UNIT_SECONDS.d

/** Único canal que recebe sessão hoje: o site, pelo servidor do Next. */
export const WEB_CHANNEL = 'web'

/** Sessões removidas do escritor por comando. */
export const WRITER_REMOVE_BATCH_SIZE = 64
