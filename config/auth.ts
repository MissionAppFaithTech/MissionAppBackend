import { SessionGuard } from '#auth/guards/session_guard'
import { defineConfig } from '@adonisjs/auth'
import type { Authenticators, InferAuthEvents, InferAuthenticators } from '@adonisjs/auth/types'

const authConfig = defineConfig({
  /**
   * Guard padrão usado quando nenhum guard é especificado explicitamente.
   */
  default: 'session',

  guards: {
    /** Access token curto, vinculado ao navegador e confirmado no banco (ADR-0049). */
    session: (ctx) => new SessionGuard(ctx),
  },
})

export default authConfig

/**
 * Inferência de tipos a partir dos guards de auth
 * configurados.
 */
declare module '@adonisjs/auth/types' {
  export interface Authenticators extends InferAuthenticators<typeof authConfig> {}
}
declare module '@adonisjs/core/types' {
  interface EventsList extends InferAuthEvents<Authenticators> {}
}
