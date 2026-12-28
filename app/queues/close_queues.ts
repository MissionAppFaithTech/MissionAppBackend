import { QUEUE_CLOSE_TIMEOUT_MS } from '#constants/queue'
import type { Logger } from '@adonisjs/core/logger'
import { setTimeout as delay } from 'node:timers/promises'

type Closable = { name: string; close(): Promise<void>; disconnect(): Promise<void> }

type CloseQueuesOptions = {
  /** Encerrado primeiro: o job em andamento ainda pode usar as filas. */
  worker: Closable
  queues: Closable[]
  logger: Pick<Logger, 'warn'>
  timeoutMs?: number
}

/**
 * Encerra um worker e as filas que ele usa, para o hook `terminating` dos
 * comandos. Nunca rejeita: um erro aqui impediria o AdonisJS de encerrar os
 * providers (ex.: conexões do banco).
 *
 * NOTE: `close()` do BullMQ espera o Dragonfly responder e, com ele fora do ar,
 * não termina nunca. Passado o prazo, as conexões são cortadas.
 *
 * @param options Worker, filas e logger; `timeoutMs` substitui o prazo padrão.
 * @returns Nada; falhas vão para o log.
 * @example
 * this.app.terminating(() => closeQueues({ worker, queues: [queue, emailQueue], logger }))
 */
export async function closeQueues({
  worker,
  queues,
  logger,
  timeoutMs = QUEUE_CLOSE_TIMEOUT_MS,
}: CloseQueuesOptions): Promise<void> {
  const closeAll = async (targets: Closable[]) => {
    // NOTE: allSettled: a falha de uma não pode deixar as outras abertas
    const results = await Promise.allSettled(targets.map(async (target) => target.close()))
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        logger.warn({ err: result.reason, queue: targets[index].name }, 'queue did not close')
      }
    })
  }

  const timer = new AbortController()
  const closed = await Promise.race([
    closeAll([worker])
      .then(() => closeAll(queues))
      .then(() => true),
    delay(timeoutMs, false, { signal: timer.signal }),
  ])
  timer.abort()
  if (closed) return

  logger.warn({ timeoutMs }, 'queues did not close in time, dropping connections')
  // Sem esperar: cortar a conexão também pode não terminar
  void Promise.allSettled([worker, ...queues].map(async (target) => target.disconnect()))
}
