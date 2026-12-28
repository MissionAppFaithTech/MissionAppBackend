/**
 * Espera todas as operações terminarem e só então devolve os resultados ou lança
 * a primeira falha, na ordem da lista. Use no lugar de `Promise.all`, que
 * abandona as demais na primeira falha: elas continuam rodando sem ninguém ver o
 * resultado, às vezes depois de a transação ou o processo que as criou terminar.
 *
 * NOTE: não limita o tempo de espera. Para encerrar recursos, use `closeGracefully`.
 *
 * @param operations Operações independentes, já iniciadas. Consultas na mesma
 *                   transação não são independentes: faça uma por vez.
 * @returns Os resultados, na mesma ordem.
 * @throws A primeira falha da lista, sem alterar o tipo do erro.
 * @example
 * const [user, posts] = await settleAll([findUser(id), listPosts(id)])
 */
export async function settleAll<const Operations extends readonly unknown[]>(
  operations: Operations
): Promise<{ -readonly [Index in keyof Operations]: Awaited<Operations[Index]> }> {
  const results = await Promise.allSettled(operations)
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason

  // O tipo da tupla se perde no `map`; a ordem e o tamanho são os mesmos
  return results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as {
    -readonly [Index in keyof Operations]: Awaited<Operations[Index]>
  }
}
