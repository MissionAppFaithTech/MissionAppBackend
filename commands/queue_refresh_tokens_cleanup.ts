import { purgeCredentialAttempts } from '#jobs/auth/purge_credential_attempts_job'
import { purgeEnvelopeUses } from '#jobs/auth/purge_envelope_uses_job'
import { bullMQConnection } from '#config/redis'
import { purgeExpiredRefreshTokens } from '#jobs/auth/purge_expired_refresh_tokens_job'
import { WORKER_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import { queueResource } from '#queues/queue_resource'
import { closeGracefully } from '#utils/close_gracefully'
import { BaseCommand } from '@adonisjs/core/ace'
import applicationLogger from '@adonisjs/core/services/logger'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { Queue, Worker } from 'bullmq'

const QUEUE_NAME = 'refresh-tokens-cleanup'
const JOB_NAME = 'purge-expired-refresh-tokens'
/** Diariamente às 3h — expressão cron padrão. */
const CLEANUP_CRON_SCHEDULE = '0 3 * * *'

export default class QueueRefreshTokensCleanup extends BaseCommand {
  static commandName = 'queue:refresh-tokens-cleanup'
  static description =
    'Inicia o worker que expurga refresh_tokens expirados/revogados periodicamente'

  static options: CommandOptions = { startApp: true }

  async run() {
    const queue = new Queue(QUEUE_NAME, { connection: bullMQConnection })

    // NOTE: repeatable job — desde o BullMQ v6, `repeat` não é mais aceito em
    // `.add()` (ver JobSchedulerJobOptions); `upsertJobScheduler` é idempotente
    // pelo id do scheduler, então reiniciar o worker não cria entradas
    // duplicadas na fila.
    await queue.upsertJobScheduler(JOB_NAME, { pattern: CLEANUP_CRON_SCHEDULE }, { name: JOB_NAME })

    const worker = new Worker(
      QUEUE_NAME,
      async () => {
        const deletedCount = await purgeExpiredRefreshTokens()
        this.logger.info(`refresh_tokens purgados: ${deletedCount}`)
        this.logger.info(`tentativas de senha removidas: ${await purgeCredentialAttempts()}`)
        this.logger.info(`usos de formulários removidos: ${await purgeEnvelopeUses()}`)
      },
      { connection: bullMQConnection }
    )

    worker.on('failed', (job, err) => {
      this.logger.error(`job ${job?.id} falhou: ${err.message}`)
    })

    this.logger.info(`worker escutando fila "${QUEUE_NAME}" (jobs: ${JOB_NAME})`)

    // NOTE: no SIGTERM (ex.: `docker stop`) o `app.terminate()` dispara este
    // hook — fecha worker e fila, liberando as conexões com o DragonflyDB;
    // sem isso o processo não encerra sozinho.
    this.app.terminating(() =>
      closeGracefully({
        // O worker primeiro: o job em andamento ainda pode usar a fila
        steps: [[queueResource(worker)], [queueResource(queue)]],
        logger: applicationLogger,
        timeoutMs: WORKER_CLOSE_TIMEOUT_MS,
      })
    )

    // NOTE: mantém o processo do comando vivo enquanto o worker escuta a fila
    await new Promise(() => {})
  }
}
