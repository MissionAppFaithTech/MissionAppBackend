import type { HttpContext } from '@adonisjs/core/http'

/**
 * Sinal que dispara quando o cliente fecha a conexão antes da resposta. Serve
 * para tirar da fila um trabalho caro que ninguém mais espera (ADR-0047).
 *
 * @param ctx Contexto da requisição.
 * @returns Sinal para `PasswordHasherService`.
 * @example
 * await User.verifyCredentials(login, password, clientGoneSignal(ctx))
 */
export function clientGoneSignal({ response }: Pick<HttpContext, 'response'>): AbortSignal {
  const controller = new AbortController()
  const raw = response.response
  raw.once('close', () => {
    if (!raw.writableEnded) controller.abort()
  })
  return controller.signal
}
