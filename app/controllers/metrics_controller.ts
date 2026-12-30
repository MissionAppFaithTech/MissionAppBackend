import { ServiceMetrics } from '#services/shared/service_metrics'
import env from '#start/env'
import { sameSecret } from '#utils/same_secret'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Medidas para o Prometheus (ADR-0055). Sem o segredo, a rota responde como se não existisse, e
 * o nginx entre o site e a API também não a repassa.
 */
export default class MetricsController {
  @inject()
  async show({ request, response }: HttpContext, metrics: ServiceMetrics) {
    const token = env.get('METRICS_TOKEN')?.release()
    if (!token || !sameSecret(request.header('authorization') ?? '', `Bearer ${token}`)) {
      return response.notFound({ message: 'Rota não encontrada.', code: 'E_ROUTE_NOT_FOUND' })
    }

    response.header('Cache-Control', 'no-store')
    response.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
    return response.send(await metrics.render())
  }
}
