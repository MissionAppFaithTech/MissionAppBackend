import { sessionEngine } from '#services/auth/session/session_engine'
import { sessionProofOrFail } from '#utils/browser_binding'
import { refreshSessionValidator } from '#validators/user/refresh_session'
import type { HttpContext } from '@adonisjs/core/http'

export default class RefreshTokensController {
  async store({ request, response, serialize }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    const payload = await request.validateUsing(refreshSessionValidator)
    const { sessions } = await sessionEngine()

    const issued = await sessions.refresh({
      userId: payload.sub,
      familyId: payload.fid,
      writerEpoch: payload.writerEpoch,
      generation: payload.generation,
      refreshToken: payload.refreshToken,
      ...sessionProofOrFail(request),
    })

    return serialize(issued)
  }
}
