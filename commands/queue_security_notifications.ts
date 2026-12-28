import { bullMQConnection } from '#config/redis'
import {
  DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME,
  PURGE_SECURITY_NOTIFICATIONS_JOB_NAME,
  SECURITY_NOTIFICATION_DISPATCH_INTERVAL_MS,
  SECURITY_NOTIFICATION_PURGE_CRON_SCHEDULE,
  SECURITY_NOTIFICATION_QUEUE_NAME,
} from '#constants/security_notification'
import { purgeSecurityNotifications } from '#jobs/security_notification/purge_security_notifications_job'
import { WORKER_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import { queueResource } from '#queues/queue_resource'
import { closeGracefully } from '#utils/close_gracefully'
import { BaseCommand } from '@adonisjs/core/ace'
import applicationLogger from '@adonisjs/core/services/logger'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { Queue, Worker } from 'bullmq'

// NOTE: o despacho roda a cada 5s; sem remoção automática o histórico cresceria sem limite
const JOB_OPTIONS = { removeOnComplete: true, removeOnFail: 100, attempts: 1 }

export default class QueueSecurityNotifications extends BaseCommand {
  static commandName = 'queue:security-notifications'
  static description =
    'Inicia o worker que leva os avisos de segurança gravados no banco à fila de e-mail e limpa os antigos'

  static options: CommandOptions = { startApp: true }

  async run() {
    // NOTE: import tardio: o Ace carrega todos os comandos ao iniciar, e a conexão que a
    // fila de e-mail abre ao ser importada impediria qualquer outro comando de encerrar
    const { emailQueue } = await import('#queues/email_queue')
    const { DispatchSecurityNotificationsService } =
      await import('#services/security_notification/dispatch_security_notifications_service')

    const queue = new Queue(SECURITY_NOTIFICATION_QUEUE_NAME, { connection: bullMQConnection })

    await queue.upsertJobScheduler(
      DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME,
      { every: SECURITY_NOTIFICATION_DISPATCH_INTERVAL_MS },
      { name: DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME, opts: JOB_OPTIONS }
    )
    await queue.upsertJobScheduler(
      PURGE_SECURITY_NOTIFICATIONS_JOB_NAME,
      { pattern: SECURITY_NOTIFICATION_PURGE_CRON_SCHEDULE },
      { name: PURGE_SECURITY_NOTIFICATIONS_JOB_NAME, opts: JOB_OPTIONS }
    )

    const worker = new Worker(
      SECURITY_NOTIFICATION_QUEUE_NAME,
      async (job) => {
        if (job.name === DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME) {
          await new DispatchSecurityNotificationsService().execute()
          return
        }

        if (job.name === PURGE_SECURITY_NOTIFICATIONS_JOB_NAME) {
          this.logger.info(`avisos de segurança removidos: ${await purgeSecurityNotifications()}`)
        }
      },
      { connection: bullMQConnection }
    )

    worker.on('failed', (job, err) => {
      this.logger.error(`job ${job?.id} (${job?.name}) falhou: ${err.message}`)
    })

    this.logger.info(
      `worker escutando fila "${SECURITY_NOTIFICATION_QUEUE_NAME}" (jobs: ${DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME}, ${PURGE_SECURITY_NOTIFICATIONS_JOB_NAME})`
    )

    this.app.terminating(() =>
      closeGracefully({
        // O worker primeiro: o job em andamento ainda pode usar as filas
        steps: [[queueResource(worker)], [queueResource(queue), queueResource(emailQueue)]],
        logger: applicationLogger,
        timeoutMs: WORKER_CLOSE_TIMEOUT_MS,
      })
    )

    // NOTE: mantém o processo do comando vivo enquanto o worker escuta a fila
    await new Promise(() => {})
  }
}
