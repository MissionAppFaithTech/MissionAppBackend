import db from '@adonisjs/lucid/services/db'

type WithHooks = {
  hooks: { runner(event: 'after:commit'): { run(): Promise<void> }; clear(event: string): void }
}

/**
 * Roda o que a API deixou para depois do commit.
 *
 * Os testes correm dentro de uma transação que é desfeita no fim. A partir do Lucid 22.6, o que
 * espera o commit só roda quando a transação de fora termina, e a dos testes nunca termina assim.
 *
 * @example
 * await client.post(url).json(body)
 * await runCommitHooks()
 */
export async function runCommitHooks(): Promise<void> {
  const transaction = db.connectionGlobalTransactions.get(db.primaryConnectionName)
  if (!transaction) throw new Error('runCommitHooks só serve dentro de uma transação global')
  const { hooks } = transaction as unknown as WithHooks
  const pending = hooks.runner('after:commit')
  await pending.run()
  hooks.clear('after:commit')
}
