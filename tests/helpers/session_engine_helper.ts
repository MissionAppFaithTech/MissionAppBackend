import { AccessTokenService } from '#services/auth/session/access_token_service'
import { RefreshIncidentService } from '#services/auth/session/refresh_incident_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import { SessionAuthority } from '#services/auth/session/session_authority'
import { parseAccessTokenConfig } from '#services/auth/session/session_config'
import type { AccessTokenConfig } from '#services/auth/session/session_config'
import { SessionService } from '#services/auth/session/session_service'
import type { WriterSandbox } from '#tests/helpers/refresh_writer_helper'
import type { IssuedSession, RefreshInput } from '#types/services/auth/session'
import type User from '#models/user'
import { browserBinding, newRefreshSecret } from '#utils/session_secret'
import db from '@adonisjs/lucid/services/db'
import { createHash, randomBytes } from 'node:crypto'

export const randomSigningKey = () => randomBytes(32).toString('base64url')

export function testTokenConfig(
  overrides: Partial<Parameters<typeof parseAccessTokenConfig>[0]> = {}
): AccessTokenConfig {
  return parseAccessTokenConfig({
    keysJson: JSON.stringify({ atual: randomSigningKey() }),
    activeKid: 'atual',
    issuer: 'api-de-teste',
    audience: 'site-de-teste',
    writerEpoch: 'epoca-1',
    ...overrides,
  })
}

/** O que o site envia no lugar da prova: o SHA-256 dela. */
export const proofDigestOf = (proof: string) =>
  createHash('sha256').update(proof).digest('base64url')

/** Um navegador: a prova dele nunca muda durante a sessão. */
export const newBrowser = () => browserBinding(newRefreshSecret())!

/** Motor de sessões completo sobre o banco e o escritor reais. */
export function sessionEngine(
  sandbox: WriterSandbox,
  { writer = sandbox.writer }: { writer?: RefreshWriter } = {}
) {
  const { epoch: writerEpoch } = sandbox.namespace
  const tokens = new AccessTokenService(testTokenConfig({ writerEpoch }))
  const incidents = new RefreshIncidentService(writer, writerEpoch)
  const sessions = new SessionService({ writer, tokens, incidents, writerEpoch })
  return { writer, tokens, incidents, sessions, authority: new SessionAuthority() }
}

export type TestEngine = ReturnType<typeof sessionEngine>

export async function signInWith(engine: TestEngine, user: User, binding = newBrowser()) {
  const issued = await db.transaction((trx) => engine.sessions.open(user, binding, trx))
  return { issued, binding }
}

/** Pedido de renovação que o site faria com esta sessão. */
export function refreshInputOf(
  { session, refreshToken }: IssuedSession,
  binding: Buffer
): RefreshInput {
  return {
    userId: session.sub,
    familyId: session.fid,
    contextId: session.contextId,
    writerEpoch: session.writerEpoch,
    binding,
    generation: session.generation,
    refreshToken,
  }
}
