import type { ClosableResource } from '#utils/close_gracefully'
import type { Queue, Worker } from 'bullmq'

/** Adapta um worker ou uma fila do BullMQ para `closeGracefully`. */
export function queueResource(queue: Pick<Queue | Worker, 'name' | 'close' | 'disconnect'>) {
  return {
    name: queue.name,
    close: async () => queue.close(),
    abort: async () => queue.disconnect(),
  } satisfies ClosableResource
}
