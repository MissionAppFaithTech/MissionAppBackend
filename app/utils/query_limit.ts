/** O que o `pg` diz do estado de uma conexão. */
type ConnectionState = {
  /** `false` enquanto a última consulta não foi respondida. */
  readyForQuery: boolean
  /** `I` fora de uma transação; `T` ou `E` dentro de uma. */
  getTransactionStatus(): string | null
}

/**
 * A conexão pode atender o próximo pedido. Uma que travou ainda espera a resposta anterior e, se
 * a rede voltar, pode acordar com a transação de outra pessoa aberta.
 */
function isReusable(connection: ConnectionState): boolean {
  return connection.readyForQuery && connection.getTransactionStatus() === 'I'
}

/**
 * Limite de espera por consulta. O driver desiste no prazo mesmo sem resposta nenhuma, e o
 * PostgreSQL cancela a consulta no mesmo prazo, para ela não terminar depois de recusada.
 *
 * @param limitMs Prazo em milissegundos. Ausente, sem limite.
 * @returns Opções da conexão e do conjunto de conexões.
 * @example
 * const { connection, pool } = queryLimit(10_000)
 */
export function queryLimit(limitMs?: number) {
  return {
    connection: limitMs ? { query_timeout: limitMs, statement_timeout: limitMs } : {},
    pool: { validate: isReusable },
  }
}

const REQUEST_MS = 10_000
const WORKER_MS = 60_000
const COMMAND_MS = 15 * 60_000

type QueryLimitContext = {
  environment: string
  /** Comando Ace em execução, quando houver. */
  command?: string
  requestMs?: number
  workerMs?: number
  commandMs?: number
}

/**
 * Prazo de cada consulta, conforme quem espera por ela (ADR-0051). Uma pessoa espera pouco; um
 * job trabalha em lotes pequenos e é tentado de novo; uma migration pode levar minutos.
 *
 * @returns Prazo em milissegundos.
 * @example
 * queryLimitFor({ environment: 'console', command: 'queue:workers' }) // 60_000
 */
export function queryLimitFor(context: QueryLimitContext): number {
  if (context.environment === 'web') return context.requestMs ?? REQUEST_MS
  if (context.command?.startsWith('queue:')) return context.workerMs ?? WORKER_MS
  return context.commandMs ?? COMMAND_MS
}
