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
