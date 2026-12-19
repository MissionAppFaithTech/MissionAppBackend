/**
 * Tentativas dos jobs das filas de e-mail e de busca: até 5 execuções com
 * espera exponencial a partir de 5 s, como a fila de mídia. Os jobs dessas
 * filas são idempotentes (enviar o mesmo aviso, indexar ou remover o mesmo
 * documento), então retentar é seguro.
 */
export const QUEUE_RETRY_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
} as const
