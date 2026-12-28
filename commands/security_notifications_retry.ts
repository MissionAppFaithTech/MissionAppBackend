import { RetrySecurityNotificationsService } from '#services/security_notification/retry_security_notifications_service'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

export default class SecurityNotificationsRetry extends BaseCommand {
  static commandName = 'security-notifications:retry'
  static description =
    'Recoloca para envio os avisos de segurança que esgotaram as tentativas (todos, ou só o de --id)'

  static options: CommandOptions = { startApp: true }

  @flags.string({ description: 'Id do aviso (padrão: todos os que falharam)' })
  declare id?: string

  async run() {
    const count = await new RetrySecurityNotificationsService().execute(this.id)

    if (count === 0) {
      this.logger.warning('nenhum aviso com falha encontrado')
      if (this.id) this.exitCode = 1
      return
    }
    this.logger.success(`avisos recolocados para envio: ${count}`)
  }
}
