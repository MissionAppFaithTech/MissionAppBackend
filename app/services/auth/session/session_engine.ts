import { AccessTokenService } from '#services/auth/session/access_token_service'
import { RefreshIncidentService } from '#services/auth/session/refresh_incident_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import { SessionAuthority } from '#services/auth/session/session_authority'
import type { AccessTokenConfig } from '#services/auth/session/session_config'
import { SessionService } from '#services/auth/session/session_service'
import app from '@adonisjs/core/services/app'

/** As partes do motor de sessões (ADR-0049), com a mesma época e as mesmas chaves. */
export class SessionEngine {
  readonly tokens: AccessTokenService
  readonly incidents: RefreshIncidentService
  readonly sessions: SessionService
  readonly authority = new SessionAuthority()
  readonly writer: RefreshWriter

  /**
   * @param writer Escritor das sessões.
   * @param config Chaves, identificação e época.
   */
  constructor(writer: RefreshWriter, config: AccessTokenConfig) {
    const { writerEpoch } = config
    this.writer = writer
    this.tokens = new AccessTokenService(config)
    this.incidents = new RefreshIncidentService(writer, writerEpoch)
    this.sessions = new SessionService({
      writer,
      tokens: this.tokens,
      incidents: this.incidents,
      writerEpoch,
    })
  }
}

/**
 * Motor de sessões deste processo (`SessionProvider`). Só é montado quando alguém o
 * usa: um worker de fila não precisa das chaves de sessão.
 *
 * @returns O motor, único por processo.
 * @example
 * const { sessions } = await sessionEngine()
 */
export function sessionEngine(): Promise<SessionEngine> {
  return app.container.make(SessionEngine)
}
