import { emailQueue } from '#queues/email_queue'

/** Os mais antigos entram na conta primeiro; olhar poucos basta para achar o atraso. */
const OLDEST_JOBS = 20

/** Há quantos segundos o e-mail mais antigo está na fila, contando os que falharam e vão tentar de novo. */
export async function queuedEmailDelaySeconds(): Promise<number> {
  const waiting = ['wait', 'delayed', 'prioritized', 'active'] as const
  const jobs = await emailQueue.getJobs([...waiting], 0, OLDEST_JOBS - 1, true)
  const now = Date.now()
  // NOTE: um job removido entre a lista e a leitura volta vazio
  const ages = jobs.filter(Boolean).map(({ timestamp }) => (now - timestamp) / 1000)
  return Math.max(0, ...ages)
}
