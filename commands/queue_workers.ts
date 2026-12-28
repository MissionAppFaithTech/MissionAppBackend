import { bullMQConnection } from '#config/redis'
import { EMAIL_QUEUE_NAME } from '#constants/mail'
import { workerRegistry } from '#queues/worker_registry'
import {
  isSealedQueuePayload,
  openQueuePayload,
} from '#services/shared/crypto/queue_payload_cipher'
import { WORKER_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import { queueResource } from '#queues/queue_resource'
import { closeGracefully } from '#utils/close_gracefully'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import applicationLogger from '@adonisjs/core/services/logger'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { Worker } from 'bullmq'

export default class QueueWorkers extends BaseCommand {
  static commandName = 'queue:workers'
  static description = 'Inicia os workers BullMQ registrados em app/queues/worker_registry.ts'

  static options: CommandOptions = { startApp: true }

  @flags.string({
    description: 'Processa só a fila informada (padrão: todas as registradas)',
  })
  declare only?: string

  async run() {
    const entries = this.only
      ? workerRegistry.filter((entry) => entry.queueName === this.only)
      : workerRegistry

    if (this.only && entries.length === 0) {
      this.logger.error(`fila "${this.only}" não encontrada em worker_registry.ts`)
      this.exitCode = 1
      return
    }

    // NOTE: mais de uma entrada pode compartilhar a mesma fila (ex: todos os
    // emails) — 1 Worker por fila única, processor despacha por `job.name`.
    const queueNames = [...new Set(entries.map((entry) => entry.queueName))]
    const workers = queueNames.map((queueName) => this.#startWorker(queueName, entries))

    // NOTE: no SIGTERM (ex.: `docker stop`) o `app.terminate()` dispara este
    // hook, que espera os jobs em andamento terminarem e libera as conexões
    // com o DragonflyDB; sem isso o processo não encerra sozinho.
    this.app.terminating(() =>
      closeGracefully({
        steps: [workers.map(queueResource)],
        logger: applicationLogger,
        timeoutMs: WORKER_CLOSE_TIMEOUT_MS,
      })
    )

    // NOTE: mantém o processo do comando vivo enquanto os workers escutam as filas
    await new Promise(() => {})
  }

  #startWorker(queueName: string, entries: typeof workerRegistry): Worker {
    const handlersByJobName = new Map(
      entries
        .filter((entry) => entry.queueName === queueName)
        .map((entry) => [entry.jobName, entry.handle])
    )

    const worker = new Worker(
      queueName,
      async (job) => {
        const handle = handlersByJobName.get(job.name)
        if (!handle) {
          throw new Error(
            `nenhum handler registrado para o job "${job.name}" na fila "${queueName}"`
          )
        }
        const payload = isSealedQueuePayload(job.data)
          ? await openQueuePayload(queueName, job.name, job.data)
          : queueName === EMAIL_QUEUE_NAME
            ? (() => {
                throw new Error(
                  `job "${job.name}" na fila "${queueName}" rejeitado: payload não cifrado`
                )
              })()
            : job.data
        await handle(payload)
      },
      { connection: bullMQConnection }
    )

    worker.on('failed', (job, err) => {
      this.logger.error(`[${queueName}] job ${job?.id} (${job?.name}) falhou: ${err.message}`)
    })

    this.logger.info(
      `worker escutando fila "${queueName}" (jobs: ${[...handlersByJobName.keys()].join(', ')})`
    )

    return worker
  }
}
