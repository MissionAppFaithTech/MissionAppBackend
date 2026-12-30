import { SCHEDULED_JOB_OPTIONS } from '#constants/queue'
import { purgeCredentialAttempts } from '#jobs/auth/purge_credential_attempts_job'
import { purgeEnvelopeUses } from '#jobs/auth/purge_envelope_uses_job'
import { bullMQConnection } from '#config/redis'
import { purgeAuthSessions } from '#jobs/auth/purge_auth_sessions_job'
import { WORKER_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import { queueResource } from '#queues/queue_resource'
import { closeGracefully } from '#utils/close_gracefully'
import { BaseCommand } from '@adonisjs/core/ace'
import applicationLogger from '@adonisjs/core/services/logger'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { Queue, Worker } from 'bullmq'

const QUEUE_NAME = 'auth-cleanup'
const JOB_NAME = 'purge-auth-records'
/** Diariamente às 3h — expressão cron padrão. */
const CLEANUP_CRON_SCHEDULE = '0 3 * * *'

export default class QueueAuthCleanup extends BaseCommand {
  static commandName = 'queue:auth-cleanup'
  static description =
    'Inicia o worker que apaga, todo dia, sessões encerradas e outros registros de acesso vencidos'

  static options: CommandOptions = { startApp: true }

  async run() {
    const queue = new Queue(QUEUE_NAME, { connection: bullMQConnection })

    // NOTE: repeatable job — desde o BullMQ v6, `repeat` não é mais aceito em
    // `.add()` (ver JobSchedulerJobOptions); `upsertJobScheduler` é idempotente
    // pelo id do scheduler, então reiniciar o worker não cria entradas
    // duplicadas na fila.
    await queue.upsertJobScheduler(
      JOB_NAME,
      { pattern: CLEANUP_CRON_SCHEDULE },
      { name: JOB_NAME, opts: SCHEDULED_JOB_OPTIONS }
    )

    const worker = new Worker(
      QUEUE_NAME,
      async () => {
        this.logger.info(`sessões removidas: ${await purgeAuthSessions()}`)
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
