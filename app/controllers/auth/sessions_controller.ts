import type { HttpContext } from '@adonisjs/core/http'

export default class SessionsController {
  async show({ auth, serialize }: HttpContext) {
    const guard = auth.use('session')
    const { id, contextId, role, accessExpiresAt } = await guard.identify()

    return serialize({ session: { sub: id, contextId, role, accessExpiresAt } })
  }
}
