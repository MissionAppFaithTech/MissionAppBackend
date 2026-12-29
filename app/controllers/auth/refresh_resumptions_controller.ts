import { sessionEngine } from '#services/auth/session/session_engine'
import { refreshInputOf } from '#utils/refresh_input'
import type { HttpContext } from '@adonisjs/core/http'

export default class RefreshResumptionsController {
  /** Repete a renovação cuja resposta se perdeu. */
  async store({ request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    const input = await refreshInputOf(request)
    const { sessions } = await sessionEngine()

    return serialize(await sessions.resume(input))
  }
}
