/** Nome do job dentro da fila única de email (`EMAIL_QUEUE_NAME`, ver `#constants/mail`). */
export const SECURITY_NOTIFICATION_EMAIL_JOB_NAME = 'send-security-notification'

/** Fila do despacho periódico e da limpeza (`queue:security-notifications`). */
export const SECURITY_NOTIFICATION_QUEUE_NAME = 'security-notifications'
export const DISPATCH_SECURITY_NOTIFICATIONS_JOB_NAME = 'dispatch-security-notifications'
export const PURGE_SECURITY_NOTIFICATIONS_JOB_NAME = 'purge-security-notifications'

/** Intervalo entre despachos: atraso máximo de um aviso antes de entrar na fila. */
export const SECURITY_NOTIFICATION_DISPATCH_INTERVAL_MS = 5_000
export const SECURITY_NOTIFICATION_BATCH_SIZE = 50
/** Diariamente às 3h15 — expressão cron padrão. */
export const SECURITY_NOTIFICATION_PURGE_CRON_SCHEDULE = '15 3 * * *'

/** Espera antes de cada nova tentativa, em minutos (ADR-0048): seis envios no total. */
export const SECURITY_NOTIFICATION_RETRY_MINUTES = [1, 5, 30, 120, 360] as const
export const SECURITY_NOTIFICATION_MAX_ATTEMPTS = SECURITY_NOTIFICATION_RETRY_MINUTES.length + 1
/** Variação aleatória da espera, para as falhas de uma queda não voltarem todas juntas. */
export const SECURITY_NOTIFICATION_RETRY_JITTER = 0.1

/** Tempo que um processo tem para concluir o que reservou, antes de outro assumir. */
export const SECURITY_NOTIFICATION_RESERVATION_SECONDS = 120

/** Retenção do registro (sem o destinatário, depois do envio). */
export const SECURITY_NOTIFICATION_RETENTION_DAYS = 90
