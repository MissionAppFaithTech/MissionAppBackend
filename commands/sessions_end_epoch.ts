import { EndSessionEpochService } from '#services/auth/end_session_epoch_service'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

export default class SessionsEndEpoch extends BaseCommand {
  static commandName = 'sessions:end-epoch'
  static description =
    'Encerra no banco as sessões de uma época do escritor que já não é usada, depois de perder os dados dele'

  static options: CommandOptions = { startApp: true }

  @flags.string({ description: 'Época antiga, a que estava em REFRESH_WRITER_EPOCH' })
  declare epoch: string

  async run() {
    if (!this.epoch) {
      this.logger.error('informe a época antiga em --epoch')
      this.exitCode = 1
      return
    }
    const count = await new EndSessionEpochService().execute(this.epoch)
    if (count === null) {
      this.logger.error(
        `${this.epoch} ainda está em uso: troque REFRESH_WRITER_EPOCH e publique antes`
      )
      this.exitCode = 1
      return
    }
    this.logger.success(`sessões encerradas: ${count}`)
  }
}
