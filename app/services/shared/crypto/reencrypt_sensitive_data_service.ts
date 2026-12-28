import { BlindIndex } from '#services/shared/crypto/blind_index'
import type { KmsDriver } from '#services/shared/crypto/kms/key_management_provider'
import {
  getKeyManagementProvider,
  getKmsEnvelopeCipher,
} from '#services/shared/crypto/kms/kms_factory'
import type { CipherDomain } from '#services/shared/crypto/sensitive_data_cipher'
import db from '@adonisjs/lucid/services/db'

export type ReencryptSummary = {
  driver: KmsDriver
  dryRun: boolean
  financialConfigs: number
  users: number
  missionaries: number
  workAddresses: number
  securityNotifications: number
  blindIndexesRehashed: number
  totalReencrypted: number
  skipped: number
}

export type ReencryptOptions = {
  domain?: 'all' | CipherDomain
  batchSize?: number
  dryRun?: boolean
  rehashBlindIndexes?: boolean
}

type TableSpec = {
  domain: CipherDomain
  table: string
  entity: string
  columns: ReadonlyArray<{ dbColumn: string; field: string }>
  extraSelect?: readonly string[]
  summaryKey:
    'financialConfigs' | 'users' | 'missionaries' | 'workAddresses' | 'securityNotifications'
}

const TABLES: readonly TableSpec[] = [
  {
    domain: 'financial',
    table: 'financial_configs',
    entity: 'financial_config',
    summaryKey: 'financialConfigs',
    extraSelect: ['missionary_id'],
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
    extraSelect: ['email_hash'],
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
    extraSelect: ['identity_type', 'identity_document_hash'],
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
  {
    domain: 'pii',
    table: 'security_notifications',
    entity: 'security_notification',
    summaryKey: 'securityNotifications',
    columns: [{ dbColumn: 'payload', field: 'payload' }],
  },
]

/**
 * Rotação idempotente e segura contra concorrência de chaves em lote
 * (ADR-0043 / ADR-0046).
 *
 * - Percorre tabelas por keyset (`id > lastId`).
 * - Quando `!dryRun`, adquire lock `FOR UPDATE` por linha dentro de transação
 *   curta e relê os valores atuais antes de gravar, evitando lost updates caso
 *   o usuário edite PII simultaneamente durante a rotação.
 * - Opcionalmente (`rehashBlindIndexes: true`) re-calcula `email_hash` e
 *   `identity_document_hash` com a chave ativa de `PII_BLIND_INDEX_KEY`.
 */
export class ReencryptSensitiveDataService {
  async execute(options: ReencryptOptions = {}): Promise<ReencryptSummary> {
    const domainFilter = options.domain ?? 'all'
    const batchSize = Math.max(1, Math.min(options.batchSize ?? 200, 1000))
    const dryRun = options.dryRun ?? false
    const rehashBlindIndexes = options.rehashBlindIndexes ?? false
    const kms = getKeyManagementProvider()
    const cipher = getKmsEnvelopeCipher()
    const blindIndex = new BlindIndex()

    const summary: ReencryptSummary = {
      driver: kms.driver,
      dryRun,
      financialConfigs: 0,
      users: 0,
      missionaries: 0,
      workAddresses: 0,
      securityNotifications: 0,
      blindIndexesRehashed: 0,
      totalReencrypted: 0,
      skipped: 0,
    }

    const targets = TABLES.filter((spec) => domainFilter === 'all' || spec.domain === domainFilter)

    for (const spec of targets) {
      await this.reencryptTable(spec, {
        batchSize,
        dryRun,
        rehashBlindIndexes,
        cipher,
        blindIndex,
        summary,
      })
    }

    return summary
  }

  private async reencryptTable(
    spec: TableSpec,
    context: {
      batchSize: number
      dryRun: boolean
      rehashBlindIndexes: boolean
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      blindIndex: BlindIndex
      summary: ReencryptSummary
    }
  ): Promise<void> {
    const selectCols = ['id', ...spec.columns.map((c) => c.dbColumn), ...(spec.extraSelect ?? [])]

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
        await this.processRow(spec, selectCols, row, rowId, context)
      }
    }
  }

  private async processRow(
    spec: TableSpec,
    selectCols: string[],
    snapshotRow: Record<string, string | null>,
    rowId: string,
    context: {
      dryRun: boolean
      rehashBlindIndexes: boolean
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      blindIndex: BlindIndex
      summary: ReencryptSummary
    }
  ): Promise<void> {
    if (context.dryRun) {
      const { updates, blindIndexUpdated } = await this.computeRowUpdates(
        spec,
        snapshotRow,
        rowId,
        context
      )
      if (Object.keys(updates).length === 0) {
        context.summary.skipped += 1
        return
      }
      this.recordRowResult(spec, blindIndexUpdated, Object.keys(updates).length, context.summary)
      return
    }

    // Checagem rápida antes de abrir transação/lock quando nada precisa mudar
    if (
      !context.rehashBlindIndexes &&
      !this.rowNeedsCipherReencryption(spec, snapshotRow, context.cipher)
    ) {
      context.summary.skipped += 1
      return
    }

    await db.transaction(async (trx) => {
      const lockedRow = (await trx
        .from(spec.table)
        .select(selectCols)
        .where('id', rowId)
        .forUpdate()
        .first()) as Record<string, string | null> | null

      if (!lockedRow) {
        context.summary.skipped += 1
        return
      }

      const { updates, blindIndexUpdated } = await this.computeRowUpdates(
        spec,
        lockedRow,
        rowId,
        context
      )

      if (Object.keys(updates).length === 0) {
        context.summary.skipped += 1
        return
      }

      await trx.from(spec.table).where('id', rowId).update(updates)
      this.recordRowResult(spec, blindIndexUpdated, Object.keys(updates).length, context.summary)
    })
  }

  private rowNeedsCipherReencryption(
    spec: TableSpec,
    row: Record<string, string | null>,
    cipher: ReturnType<typeof getKmsEnvelopeCipher>
  ): boolean {
    return spec.columns.some(({ dbColumn }) => {
      const value = row[dbColumn]
      return Boolean(value && cipher.needsReencryption(spec.domain, value))
    })
  }

  private async computeRowUpdates(
    spec: TableSpec,
    row: Record<string, string | null>,
    rowId: string,
    context: {
      rehashBlindIndexes: boolean
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      blindIndex: BlindIndex
    }
  ): Promise<{ updates: Record<string, string>; blindIndexUpdated: boolean }> {
    const aadEntityId = spec.table === 'financial_configs' ? (row.missionary_id ?? rowId) : rowId
    const updates: Record<string, string> = {}
    const openedPlaintexts = new Map<string, string>()

    for (const { dbColumn, field } of spec.columns) {
      const value = row[dbColumn]
      if (!value) continue

      if (context.cipher.needsReencryption(spec.domain, value)) {
        const plain = await context.cipher.open(spec.domain, spec.entity, aadEntityId, field, value)
        openedPlaintexts.set(dbColumn, plain)
        updates[dbColumn] = await context.cipher.seal(
          spec.domain,
          spec.entity,
          aadEntityId,
          field,
          plain
        )
      }
    }

    const blindIndexUpdated = context.rehashBlindIndexes
      ? await this.appendBlindIndexUpdates(spec, row, rowId, openedPlaintexts, context, updates)
      : false

    return { updates, blindIndexUpdated }
  }

  private async appendBlindIndexUpdates(
    spec: TableSpec,
    row: Record<string, string | null>,
    rowId: string,
    openedPlaintexts: Map<string, string>,
    context: {
      cipher: ReturnType<typeof getKmsEnvelopeCipher>
      blindIndex: BlindIndex
    },
    updates: Record<string, string>
  ): Promise<boolean> {
    if (spec.table === 'users' && row.email) {
      const plainEmail =
        openedPlaintexts.get('email') ??
        (await context.cipher.open('pii', 'user', rowId, 'email', row.email))
      const expectedHash = context.blindIndex.email(plainEmail)
      if (row.email_hash !== expectedHash) {
        updates.email_hash = expectedHash
        return true
      }
    }

    if (spec.table === 'missionaries' && row.identity_document && row.identity_type) {
      const plainDoc =
        openedPlaintexts.get('identity_document') ??
        (await context.cipher.open(
          'pii',
          'missionary',
          rowId,
          'identityDocument',
          row.identity_document
        ))
      const expectedHash = context.blindIndex.identityDocument(row.identity_type, plainDoc)
      if (row.identity_document_hash !== expectedHash) {
        updates.identity_document_hash = expectedHash
        return true
      }
    }

    return false
  }

  private recordRowResult(
    spec: TableSpec,
    blindIndexUpdated: boolean,
    updatedColumnCount: number,
    summary: ReencryptSummary
  ): void {
    const cipherUpdated = updatedColumnCount > (blindIndexUpdated ? 1 : 0)
    if (cipherUpdated) {
      summary[spec.summaryKey] += 1
      summary.totalReencrypted += 1
    }
    if (blindIndexUpdated) {
      summary.blindIndexesRehashed += 1
    }
  }
}
