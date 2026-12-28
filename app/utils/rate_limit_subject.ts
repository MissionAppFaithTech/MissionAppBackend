import { PACE_POLICIES, WINDOW_POLICIES } from '#constants/rate_limit'
import type { RateLimitPolicyName } from '#constants/rate_limit'
import type { RateLimitSubject } from '#types/services/shared/rate_limit'
import type { RequestContext } from '#types/http/context'
import { CLIENT_IP_HEADER, isAuthenticatedBffRequest, resolveClientIp } from '#utils/client_ip'
import { email } from '#validators/shared/fields/email'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import vine from '@vinejs/vine'

/** Header do BFF com o identificador anônimo do navegador, só para limites de abuso. */
export const BROWSER_ID_HEADER = 'x-missionapp-browser-id'

const BROWSER_ID_PATTERN = /^[\w-]{16,128}$/
const POLICIES = { ...PACE_POLICIES, ...WINDOW_POLICIES }
const emailValidator = vine.create({ value: email() })

const MISSING_IP_LOG_INTERVAL_MS = 60_000
let lastMissingIpLog = 0

/**
 * IP do visitante para os limites (`resolveClientIp`). Avisa quando o site se
 * autentica mas não repassa o IP: nesse caso todos os visitantes contam no IP do
 * servidor do Next, sinal de proxy mal configurado (ADR-0047).
 *
 * @param request Request atual.
 * @returns IP do visitante, ou o da conexão quando ele não veio.
 */
export function visitorIpOf(request: RequestContext): string {
  const now = Date.now()
  const missing = !request.header(CLIENT_IP_HEADER) && isAuthenticatedBffRequest(request)
  if (missing && now - lastMissingIpLog >= MISSING_IP_LOG_INTERVAL_MS) {
    lastMissingIpLog = now
    logger.warn({ event: 'visitor_ip_missing' }, 'site request without the visitor IP')
  }
  return resolveClientIp(request)
}

type SubjectResolver = (ctx: HttpContext) => string | undefined | Promise<string | undefined>

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

const RESOLVERS: Record<RateLimitSubject, SubjectResolver> = {
  ip: (ctx) => visitorIpOf(ctx.request),
  user: (ctx) => ctx.auth.use('session').principal?.id,
  browser: (ctx) => {
    // NOTE: vindo direto do cliente o valor é livre: trocar o header a cada
    // pedido daria uma cota nova. Só vale pelo BFF autenticado.
    if (!isAuthenticatedBffRequest(ctx.request)) return undefined
    const id = ctx.request.header(BROWSER_ID_HEADER)
    return id && BROWSER_ID_PATTERN.test(id) ? id : undefined
  },
  // NOTE: normaliza com o mesmo validador do login; sem isso, `ana+1@gmail.com`
  // e `ANA@gmail.com` teriam cotas separadas para a mesma conta
  email: async (ctx) => {
    const value: unknown = ctx.request.input('login') ?? ctx.request.input('email')
    const [, valid] = await emailValidator.tryValidate({ value })
    return valid?.value
  },
  code: (ctx) => text(ctx.request.input('token')),
  // NOTE: a renovação e a saída não têm guard; o id vem do site autenticado
  session: (ctx) => ctx.auth.use('session').principal?.familyId ?? text(ctx.request.input('fid')),
}

/**
 * Valor que a política conta nesta requisição.
 *
 * @param ctx Contexto da requisição.
 * @param policy Política da tabela.
 * @returns IP, id, e-mail normalizado etc.; `undefined` quando a requisição não o traz.
 */
export async function rateLimitSubjectOf(
  ctx: HttpContext,
  policy: RateLimitPolicyName
): Promise<string | undefined> {
  return RESOLVERS[POLICIES[policy].subject](ctx)
}
