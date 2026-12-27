import type { HttpContext } from '@adonisjs/core/http'

export default class BrowserAdmissionsController {
  async store({ response }: HttpContext) {
    // NOTE: a decisão já foi tomada pelos middlewares; o corpo é ignorado de
    // propósito, para que ninguém escolha cota, chave ou IP
    response.header('Cache-Control', 'no-store')
    return response.noContent()
  }
}
