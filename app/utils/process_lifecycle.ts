import { FORCED_EXIT_TIMEOUT_MS } from '#constants/shutdown'
import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Encerra o processo no SIGTERM (ex.: `docker stop`): roda os hooks da aplicação e
 * sai. Se algo travar (ex.: o banco não responde), sai mesmo assim no fim do
 * prazo, com código 1, em vez de esperar o SIGKILL.
 *
 * NOTE: `process.exit` explícito porque uma conexão que tenta se refazer mantém o
 * processo vivo para sempre depois de `terminate()`.
 *
 * @param app Aplicação em `Ignitor.tap`.
 * @returns Nada.
 * @example
 * new Ignitor(APP_ROOT, { importer }).tap((app) => exitOnSignal(app))
 */
export function exitOnSignal(app: ApplicationService): void {
  let exiting = false

  const exit = async () => {
    // Um segundo sinal não pode interromper o encerramento em andamento
    if (exiting) return
    exiting = true

    setTimeout(() => {
      process.stderr.write(`shutdown took more than ${FORCED_EXIT_TIMEOUT_MS} ms, exiting\n`)
      process.exit(1)
    }, FORCED_EXIT_TIMEOUT_MS)

    try {
      await app.terminate()
    } catch (error) {
      process.stderr.write(`shutdown failed: ${error instanceof Error ? error.stack : error}\n`)
      process.exitCode = 1
    }
    process.exit()
  }

  app.listen('SIGTERM', exit)
  app.listenIf(app.managedByPm2, 'SIGINT', exit)
}

/**
 * Encerra um processo que não conseguiu subir. Só definir `exitCode` não basta: as
 * conexões já abertas o mantêm no ar, sem atender ninguém e sem que o Docker ou o
 * Kubernetes o reiniciem.
 *
 * @param error Falha do boot.
 * @param print Impressão do erro (`prettyPrintError`).
 * @returns Nunca: o processo termina.
 * @example
 * .start().catch((error) => exitAfterFailure(error, prettyPrintError))
 */
export async function exitAfterFailure(
  error: unknown,
  print: (error: unknown) => Promise<void> | void
): Promise<never> {
  try {
    await print(error)
  } finally {
    process.exit(1)
  }
}
