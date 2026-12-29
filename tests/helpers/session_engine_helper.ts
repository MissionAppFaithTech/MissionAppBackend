import { AccessTokenService } from '#services/auth/session/access_token_service'
import { RefreshCapsuleService } from '#services/auth/session/refresh_capsule_service'
import { RefreshIncidentService } from '#services/auth/session/refresh_incident_service'
import type { RefreshWriter } from '#services/auth/session/refresh_writer'
import { SessionAuthority } from '#services/auth/session/session_authority'
import { parseAccessTokenConfig } from '#services/auth/session/session_config'
import type { AccessTokenConfig } from '#services/auth/session/session_config'
import { SessionService } from '#services/auth/session/session_service'
import type { WriterSandbox } from '#tests/helpers/refresh_writer_helper'
import type { BrowserProof, IssuedSession, RefreshInput } from '#types/services/auth/session'
import type User from '#models/user'
import { parseKeyRing } from '#utils/key_ring'
import type { KeyRing } from '#utils/key_ring'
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

/** Um navegador: a prova e a chave dele nunca mudam durante a sessão. */
export const newBrowser = (): BrowserProof => ({
  binding: browserBinding(newRefreshSecret())!,
  browserKey: randomBytes(32),
})

export const testRecoveryKeys = () =>
  parseKeyRing('REFRESH_RECOVERY', {
    keysJson: JSON.stringify({ atual: randomSigningKey() }),
    activeKid: 'atual',
  })

/** Motor de sessões completo sobre o banco e o escritor reais. */
export function sessionEngine(
  sandbox: WriterSandbox,
  {
    writer = sandbox.writer,
    config = testTokenConfig({ writerEpoch: sandbox.namespace.epoch }),
    recoveryKeys = testRecoveryKeys(),
  }: { writer?: RefreshWriter; config?: AccessTokenConfig; recoveryKeys?: KeyRing } = {}
): TestEngine {
  const { epoch: writerEpoch } = sandbox.namespace
  const tokens = new AccessTokenService(config)
  const incidents = new RefreshIncidentService(writer, writerEpoch)
  const sessions = new SessionService({
    ...{ writer, tokens, incidents, writerEpoch },
    capsules: new RefreshCapsuleService(recoveryKeys),
  })
  const authority = new SessionAuthority()
  // NOTE: outra réplica da API é outro motor com as mesmas chaves
  const replica = (changes: { writer?: RefreshWriter; recoveryKeys?: KeyRing } = {}) =>
    sessionEngine(sandbox, { writer, config, recoveryKeys, ...changes })
  return { writer, tokens, incidents, sessions, authority, replica }
}

export type TestEngine = {
  writer: RefreshWriter
  tokens: AccessTokenService
  incidents: RefreshIncidentService
  sessions: SessionService
  authority: SessionAuthority
  replica(changes?: { writer?: RefreshWriter; recoveryKeys?: KeyRing }): TestEngine
}

export async function signInWith(engine: TestEngine, user: User, browser = newBrowser()) {
  const issued = await db.transaction((trx) => engine.sessions.open(user, browser, trx))
  return { issued, ...browser, browser }
}

/** Pedido de renovação que o site faria com esta sessão. */
export function refreshInputOf(
  { session, refreshToken }: IssuedSession,
  browser: BrowserProof
): RefreshInput {
  return {
    userId: session.sub,
    familyId: session.fid,
    contextId: session.contextId,
    writerEpoch: session.writerEpoch,
    ...browser,
    generation: session.generation,
    refreshToken,
  }
}
