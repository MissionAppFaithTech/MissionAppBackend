import type { AccessPolicy } from '#types/http/access_policy'
import { USER_POLICY_BY_ROUTE } from '#constants/rate_limit'
import type { PacePolicyName } from '#constants/rate_limit'
import { UserRole } from '#enums/user/user_role'
import { serviceCounters } from '#services/shared/service_counters'
import { RateLimiter } from '#services/shared/rate_limit/rate_limiter'
import { browserKeyOf, browserKeyOrFail } from '#utils/browser_binding'
import { equalBytes } from '#utils/session_secret'
import UnsignedRequestException from '#exceptions/auth/unsigned_request_exception'
import { rejectWhenOverLimit } from '#utils/rate_limit'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

const READ_METHODS = new Set(['GET', 'HEAD'])

/** Limite da rota por usuário: o próprio, `null` se ela já tem outro, ou o do método. */
function userPolicyFor(ctx: HttpContext): PacePolicyName | null {
  const name = String(ctx.route?.name)
  if (Object.hasOwn(USER_POLICY_BY_ROUTE, name)) return USER_POLICY_BY_ROUTE[name]
  return READ_METHODS.has(ctx.request.method()) ? 'user_read' : 'user_write'
}

/** Recusas que ajudam a perceber uma queda, um limite apertado ou um ataque. */
const COUNTED_STATUS = new Set([401, 409, 429, 503])

/** Conta pela política, e não pela rota: basta para comparar e nunca leva um id. */
function countRefusals({ response }: HttpContext, policy: AccessPolicy) {
  response.onFinish((_error, { statusCode }) => {
    if (COUNTED_STATUS.has(statusCode)) serviceCounters.add(`http.${policy}.${statusCode}`)
  })
}

/**
 * Política de acesso da rota (ADR-0049). Toda rota declara a sua, e um teste falha se
 * alguma ficar sem.
 *
 * Nas privadas, a ordem é: conferir o token em memória, contar no limite da pessoa
 * (ADR-0047) e só então consultar o banco. Um token recusado ou um excesso de pedidos
 * não custa nenhuma consulta.
 */
@inject()
export default class AccessMiddleware {
  constructor(private limiter: RateLimiter) {}

  /**
   * @param ctx Contexto da requisição.
   * @param next Próximo middleware.
   * @param policy Política da rota.
   * @throws {UnsignedRequestException} A rota exige a assinatura do navegador da sessão.
   * @returns 429 no envelope de erro (ADR-0034) ao exceder; senão segue.
   */
  async handle(ctx: HttpContext, next: NextFn, policy: AccessPolicy) {
    countRefusals(ctx, policy)
    // NOTE: ignora qualquer token recebido: a resposta é a mesma para todos
    if (policy === 'public' || policy === 'lifecycle') return next()
    if (policy === 'signedLifecycle') {
      browserKeyOrFail(ctx.request)
      return next()
    }

    ctx.response.header('Cache-Control', 'private, no-store')
    const guard = ctx.auth.use('session')
    const { id, role, browserKey } = await guard.identify()
    // NOTE: cookies copiados não assinam: recusa antes da senha, do limite e do banco
    if (
      policy === 'signedWrite' &&
      !equalBytes(browserKeyOf(ctx.request) ?? undefined, browserKey)
    ) {
      throw new UnsignedRequestException()
    }

    const limit = userPolicyFor(ctx)
    if (limit && (await rejectWhenOverLimit(ctx, this.limiter, limit, id))) return

    // NOTE: única leitura que confia só no token: o feed do apoiador, com conteúdo já público
    const trustsToken = policy === 'jwtLocal' && role === UserRole.SUPPORTER
    if (!trustsToken) {
      await guard.authenticate()
      // NOTE: só registra o guard em `ctx.auth`, sem outra consulta; sozinho, trocaria o
      // motivo da recusa por um 401 genérico
      await ctx.auth.authenticateUsing(['session'])
    }
    return next()
  }
}
