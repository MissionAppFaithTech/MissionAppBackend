import { ReencryptSensitiveDataService } from '#services/shared/crypto/reencrypt_sensitive_data_service'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

export default class SecurityReencrypt extends BaseCommand {
  static commandName = 'security:reencrypt'
  static description =
    'Re-criptografa registros financeiros e PII que ainda usam chaves antigas ou formato legado para a chave ativa do KMS'

  static options: CommandOptions = { startApp: true }

  @flags.string({
    description: 'Domínio alvo: all | financial | pii',
    default: 'all',
  })
  declare domain: 'all' | CipherDomain

  @flags.number({
    description: 'Tamanho do lote de keyset por tabela',
    default: 200,
  })
  declare batchSize: number

  @flags.boolean({
    description: 'Apenas contabiliza registros pendentes de rotação sem alterar o banco',
    default: false,
  })
  declare dryRun: boolean

  @flags.boolean({
    description:
      'Recalcula blind indexes (email_hash, identity_document_hash) com PII_BLIND_INDEX_KEY ativa',
    default: false,
  })
  declare rehashBlindIndexes: boolean

  async run() {
    const validDomains = new Set(['all', 'financial', 'pii'])
    if (!validDomains.has(this.domain)) {
      this.logger.error('Opção --domain inválida. Use: all, financial ou pii.')
      this.exitCode = 1
      return
    }

    const summary = await new ReencryptSensitiveDataService().execute({
      domain: this.domain,
      batchSize: this.batchSize,
      dryRun: this.dryRun,
      rehashBlindIndexes: this.rehashBlindIndexes,
    })

    this.logger.info(
      `Rotação concluída (driver=${summary.driver}, dryRun=${summary.dryRun}): ` +
        `total=${summary.totalReencrypted} (financial_configs=${summary.financialConfigs}, ` +
        `users=${summary.users}, missionaries=${summary.missionaries}, ` +
        `work_addresses=${summary.workAddresses}, notifications=${summary.securityNotifications}), blindIndexes=${summary.blindIndexesRehashed}, ` +
        `pulados=${summary.skipped}`
    )
  }
}
