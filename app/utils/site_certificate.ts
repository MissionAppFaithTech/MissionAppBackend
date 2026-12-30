import env from '#start/env'
import type { RequestContext } from '#types/http/context'
import { sameSecret } from '#utils/same_secret'
import { assertStrongSecret } from '#utils/strong_secret'
import { X509Certificate } from 'node:crypto'

/** Certificado de quem se conectou, que o nginx conferiu com a nossa autoridade (URL-encoded). */
export const SITE_CERTIFICATE_HEADER = 'x-missionapp-client-certificate'
/** Segredo que só o nginx conhece: prova que o header acima veio dele. */
export const PROXY_SECRET_HEADER = 'x-missionapp-proxy-secret'

/** O último certificado conferido: o site usa o mesmo em todos os pedidos. */
let last: { encoded: string; name: string; certificate: X509Certificate | null } | undefined

/**
 * O certificado, se ele foi emitido para o serviço `name`. Só os nomes de serviço (SAN)
 * contam, sem curinga: o nome antigo (CN) é texto livre, e o nginx não os confere.
 */
function certificateFor(name: string, encoded: string): X509Certificate | null {
  if (last?.encoded === encoded && last.name === name) return last.certificate
  let certificate: X509Certificate | null = null
  try {
    const read = new X509Certificate(decodeURIComponent(encoded))
    if (read.checkHost(name, { subject: 'never', wildcards: false })) certificate = read
  } catch {
    // Ilegível: o mesmo que não ter certificado
  }
  last = { encoded, name, certificate }
  return certificate
}

/**
 * Confere se o pedido chegou pelo nginx com o certificado do site (ADR-0052). O segredo do
 * site, sozinho, não prova mais quem está pedindo.
 *
 * @param request Request atual.
 * @returns `true` com o certificado certo, ou sem `SITE_CERTIFICATE_NAME` (desenvolvimento).
 * @example
 * if (!hasSiteCertificate(ctx.request)) throw new BffOnlyException()
 */
export function hasSiteCertificate(request: RequestContext): boolean {
  const name = env.get('SITE_CERTIFICATE_NAME')
  if (!name) return true

  const proxySecret = env.get('PROXY_SHARED_SECRET')
  if (!proxySecret || !sameSecret(request.header(PROXY_SECRET_HEADER) ?? '', proxySecret)) {
    return false
  }
  const certificate = certificateFor(name, request.header(SITE_CERTIFICATE_HEADER) ?? '')
  if (!certificate) return false
  const now = Date.now()
  return certificate.validFromDate.getTime() <= now && now < certificate.validToDate.getTime()
}

type SiteCertificateConfig = {
  nodeEnv: 'development' | 'production' | 'test'
  certificateName?: string
  proxySecret?: string
  bffSharedSecret?: string
}

/**
 * Impede que a API suba em produção aceitando o site só pelo segredo.
 *
 * @param config Valores lidos do ambiente.
 * @throws {Error} Nome do site ausente ou com curinga; segredo do proxy ausente, fraco ou
 * igual ao do site.
 */
export function validateSiteCertificateConfiguration(config: SiteCertificateConfig): void {
  const name = config.certificateName?.trim()
  if (!name && config.nodeEnv !== 'production') return
  if (!name || name.includes('*')) {
    throw new Error('SITE_CERTIFICATE_NAME é obrigatória em produção: o nome exato do site.')
  }
  assertStrongSecret('PROXY_SHARED_SECRET', config.proxySecret)
  if (config.proxySecret === config.bffSharedSecret) {
    throw new Error('PROXY_SHARED_SECRET deve ser distinta de BFF_SHARED_SECRET.')
  }
}
