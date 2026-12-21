import {
  getKeyManagementProvider,
  getKmsEnvelopeCipher,
} from '#services/shared/crypto/kms/kms_factory'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import db from '@adonisjs/lucid/services/db'

export type ReencryptSummary = {
  driver: 'local' | 'aws_kms'
  dryRun: boolean
  financialConfigs: number
  users: number
  missionaries: number
  workAddresses: number
  totalReencrypted: number
  skipped: number
}

export type ReencryptOptions = {
  domain?: 'all' | CipherDomain
  batchSize?: number
  dryRun?: boolean
}

type TableSpec = {
  domain: CipherDomain
  table: string
  entity: string
  columns: ReadonlyArray<{ dbColumn: string; field: string }>
  summaryKey: 'financialConfigs' | 'users' | 'missionaries' | 'workAddresses'
}

const TABLES: readonly TableSpec[] = [
  {
    domain: 'financial',
    table: 'financial_configs',
    entity: 'financial_config',
    summaryKey: 'financialConfigs',
    columns: [
      { dbColumn: 'pix_key', field: 'pixKey' },
      { dbColumn: 'agency', field: 'agency' },
      { dbColumn: 'account_number', field: 'accountNumber' },
      { dbColumn: 'holder_name', field: 'holderName' },
      { dbColumn: 'holder_document', field: 'holderDocument' },
    ],
  },
  {
    domain: 'pii',
    table: 'users',
    entity: 'user',
    summaryKey: 'users',
    columns: [
      { dbColumn: 'email', field: 'email' },
      { dbColumn: 'pending_email', field: 'pendingEmail' },
      { dbColumn: 'phone_number', field: 'phoneNumber' },
      { dbColumn: 'birth_date', field: 'birthDate' },
    ],
  },
  {
    domain: 'pii',
    table: 'missionaries',
    entity: 'missionary',
    summaryKey: 'missionaries',
    columns: [{ dbColumn: 'identity_document', field: 'identityDocument' }],
  },
  {
    domain: 'pii',
    table: 'missionary_work_addresses',
    entity: 'missionary_work_address',
    summaryKey: 'workAddresses',
    columns: [
      { dbColumn: 'zip', field: 'zip' },
      { dbColumn: 'district', field: 'district' },
    ],
  },
]

/**
 * Rotação idempotente de chaves em lote (ADR-0043 / ADR-0046).
 * Percorre tabelas por keyset (`id > lastId`), re-criptografa apenas colunas
 * cujo `kid` difere da chave ativa do KMS (ou formatos legados) e pula as demais.
 */
export class ReencryptSensitiveDataService {
  async execute(options: ReencryptOptions = {}): Promise<ReencryptSummary> {
    const domainFilter = options.domain ?? 'all'
    const batchSize = Math.max(1, Math.min(options.batchSize ?? 200, 1000))
    const dryRun = options.dryRun ?? false
    const kms = getKeyManagementProvider()
    const cipher = getKmsEnvelopeCipher()

    const summary: ReencryptSummary = {
      driver: kms.driver,
      dryRun,
      financialConfigs: 0,
      users: 0,
      missionaries: 0,
      workAddresses: 0,
      totalReencrypted: 0,
      skipped: 0,
    }

    const targets = TABLES.filter((spec) => domainFilter === 'all' || spec.domain === domainFilter)

    for (const spec of targets) {
      await this.reencryptTable(spec, { batchSize, dryRun, cipher, summary })
    }

    return summary
  }

  private async reencryptTable(
    spec: TableSpec,
    context: {
      batchSize: number
      dryRun: boolean
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      summary: ReencryptSummary
    }
  ): Promise<void> {
    const selectCols = ['id', ...spec.columns.map((c) => c.dbColumn)]
    if (spec.table === 'financial_configs') {
      selectCols.push('missionary_id')
    }

    let lastId: string | null = null
    while (true) {
      const query = db
        .from(spec.table)
        .select(selectCols)
        .orderBy('id', 'asc')
        .limit(context.batchSize)
      if (lastId) query.where('id', '>', lastId)

      const rows = (await query) as Array<Record<string, string | null>>
      if (rows.length === 0) return

      for (const row of rows) {
        const rowId = row.id!
        lastId = rowId
        await this.processRow(spec, row, rowId, context)
      }
    }
  }

  private async processRow(
    spec: TableSpec,
    row: Record<string, string | null>,
    rowId: string,
    context: {
      dryRun: boolean
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      summary: ReencryptSummary
    }
  ): Promise<void> {
    const aadEntityId = spec.table === 'financial_configs' ? (row.missionary_id ?? rowId) : rowId
    const updates = await this.buildRowUpdates(spec, row, aadEntityId, context.cipher)

    if (Object.keys(updates).length === 0) {
      context.summary.skipped += 1
      return
    }

    if (!context.dryRun) {
      await db.from(spec.table).where('id', rowId).update(updates)
    }

    context.summary[spec.summaryKey] += 1
    context.summary.totalReencrypted += 1
  }

  private async buildRowUpdates(
    spec: TableSpec,
    row: Record<string, string | null>,
    aadEntityId: string,
    cipher: ReturnType<typeof getKmsEnvelopeCipher>
  ): Promise<Record<string, string>> {
    const updates: Record<string, string> = {}

    for (const { dbColumn, field } of spec.columns) {
      const value = row[dbColumn]
      if (!value || !cipher.needsReencryption(spec.domain, value)) continue

      updates[dbColumn] = await cipher.reencrypt(
        spec.domain,
        spec.entity,
        aadEntityId,
        field,
        value
      )
    }

    return updates
  }
}
