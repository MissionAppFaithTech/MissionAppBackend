import { Gender } from '#enums/user/gender'
import { toFieldErrors } from '#utils/error_envelope'
import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { errors } from '@vinejs/vine'

export default class AdminCreate extends BaseCommand {
  static commandName = 'admin:create'
  static description = 'Cria uma conta de administrador; nunca altera uma conta existente'

  static options: CommandOptions = { startApp: true }

  async run() {
    // NOTE: import tardio: o Ace carrega todos os comandos antes do boot, e a regra
    // `unique` do validator só existe depois que o Lucid sobe. No topo do arquivo,
    // isto impediria qualquer comando de iniciar
    const { signupValidator } = await import('#validators/user/signup')
    const { CreateAdminService } = await import('#services/user/create_admin_service')

    const answers = {
      fullName: await this.prompt.ask('Nome completo'),
      username: await this.prompt.ask('Nome de usuário'),
      email: await this.prompt.ask('E-mail'),
      phoneNumber: await this.prompt.ask('Telefone (ex.: +5521912345678)'),
      gender: await this.prompt.choice('Gênero', Object.values(Gender)),
      // NOTE: só por prompt: um argumento ficaria no histórico do shell e na lista de processos
      password: await this.prompt.secure('Senha'),
      passwordConfirmation: await this.prompt.secure('Confirme a senha'),
    }

    try {
      const payload = await signupValidator.validate(answers)
      const admin = await new CreateAdminService().execute(payload)
      this.logger.success(`administrador criado: ${admin.username} (${admin.id})`)
    } catch (error) {
      if (!(error instanceof errors.E_VALIDATION_ERROR)) throw error
      for (const { field, message } of toFieldErrors(error.messages)) {
        this.logger.error(`${field}: ${message}`)
      }
      this.exitCode = 1
    }
  }
}
