/*
 * Prazos do encerramento de um processo. Juntos, cabem nos 10 s que o Docker
 * espera entre o SIGTERM e o SIGKILL.
 */

/** Para um worker terminar o job em andamento; depois disso, o BullMQ o entrega a outro. */
export const WORKER_CLOSE_TIMEOUT_MS = 5000

/** Para uma conexão que não está ocupada se despedir do serviço. */
export const CONNECTION_CLOSE_TIMEOUT_MS = 1500

/** Limite do processo inteiro, com qualquer serviço travado. */
export const FORCED_EXIT_TIMEOUT_MS = 9000
