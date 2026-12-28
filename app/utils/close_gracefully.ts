import { CONNECTION_CLOSE_TIMEOUT_MS } from '#constants/shutdown'
import type { Logger } from '@adonisjs/core/logger'
import { setTimeout as delay } from 'node:timers/promises'

/** Recurso com conexão aberta: worker, fila, cliente do Dragonfly... */
export type ClosableResource = {
  name: string
  /** Encerra em ordem, terminando o que está em andamento. */
  close(): Promise<unknown>
  /** Corta a conexão, quando `close` não termina a tempo. */
  abort(): unknown
}

type CloseGracefullyOptions = {
  /** Etapas em ordem; os recursos de uma mesma etapa fecham ao mesmo tempo. */
  steps: ClosableResource[][]
  logger: Pick<Logger, 'warn'>
  timeoutMs?: number
}

/** Sem esperar: cortar a conexão também pode não terminar. */
function abortAll(resources: ClosableResource[]): void {
  void Promise.allSettled(resources.map(async (resource) => resource.abort()))
}

async function closeStep(step: ClosableResource[], logger: Pick<Logger, 'warn'>): Promise<void> {
  const results = await Promise.allSettled(step.map(async (resource) => resource.close()))
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logger.warn({ err: result.reason, resource: step[index].name }, 'resource did not close')
      abortAll([step[index]])
    }
  })
}

/**
 * Encerra recursos sem travar nem interromper o desligamento do processo: a falha
 * de um não impede os outros e, passado o prazo, as conexões são cortadas. Com o
 * Dragonfly fora do ar, `close()` do BullMQ e do ioredis pode nunca terminar.
 *
 * Nunca rejeita: um erro num hook `terminating` ou `shutdown` do AdonisJS impede
 * os seguintes de rodar (ex.: o que fecha as conexões do banco).
 *
 * @param options Etapas, logger e, opcionalmente, outro prazo (padrão: o de uma conexão).
 * @returns Nada; falhas vão para o log.
 * @example
 * await closeGracefully({ steps: [[workerResource(worker)], [queueResource(queue)]], logger })
 */
export async function closeGracefully({
  steps,
  logger,
  timeoutMs = CONNECTION_CLOSE_TIMEOUT_MS,
}: CloseGracefullyOptions): Promise<void> {
  const closeAll = async (): Promise<true> => {
    for (const step of steps) await closeStep(step, logger)
    return true
  }

  const timer = new AbortController()
  const closed = await Promise.race([
    closeAll(),
    delay(timeoutMs, false as const, { signal: timer.signal }),
  ])
  timer.abort()
  if (closed) return

  const resources = steps.flat()
  logger.warn(
    { timeoutMs, resources: resources.map(({ name }) => name) },
    'resources did not close in time, dropping connections'
  )
  abortAll(resources)
}
