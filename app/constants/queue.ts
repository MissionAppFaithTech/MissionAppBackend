/**
 * Tentativas dos jobs das filas de busca e mídia: até 5 execuções com
 * espera exponencial a partir de 5 s, removendo jobs concluídos imediatamente
 * e limitando retenção de falhas no DragonflyDB.
 */
export const QUEUE_RETRY_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: { age: 24 * 60 * 60, count: 500 },
} as const

/** Opções das tarefas agendadas: a próxima execução já é a nova tentativa. */
export const SCHEDULED_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: 100,
} as const

/**
 * Opções para filas que trafegam PII cifrada ou tokens temporários (ex.:
 * `emailQueue` com e-mails e links de reset de senha — ADR-0046): limpa
 * imediatamente após conclusão ou esgotamento das tentativas para minimizar
 * permanência no DragonflyDB.
 */
export const SENSITIVE_QUEUE_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const
