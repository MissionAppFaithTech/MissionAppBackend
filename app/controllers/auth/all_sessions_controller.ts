import { EndAllSessionsService } from '#services/auth/end_all_sessions_service'
import { resolveClientIp } from '#utils/client_ip'
import type { HttpContext } from '@adonisjs/core/http'

export default class AllSessionsController {
  async destroy({ auth, request, response }: HttpContext) {
    await new EndAllSessionsService().execute(auth.getUserOrFail(), resolveClientIp(request))

    return response.noContent()
  }
}
