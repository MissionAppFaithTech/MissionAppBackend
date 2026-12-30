/*
|--------------------------------------------------------------------------
| Entry point do Ace
|--------------------------------------------------------------------------
|
| O arquivo "console.ts" é o entrypoint para inicializar o framework de
| linha de comando do AdonisJS e executar comandos.
|
| Comandos não inicializam a aplicação, a menos que o comando em execução
| tenha a flag "options.startApp" definida como true.
|
*/

await import('reflect-metadata')
const { Ignitor, prettyPrintError } = await import('@adonisjs/core')
const { exitAfterFailure, exitOnSignal } = await import('#utils/process_lifecycle')

/**
 * URL para a raiz da aplicação. O AdonisJS precisa dela para resolver
 * paths de arquivos e diretórios para comandos de scaffolding
 */
const APP_ROOT = new URL('../', import.meta.url)

/**
 * O importer é usado para importar arquivos no contexto da
 * aplicação.
 */
const IMPORTER = (filePath: string) => {
  if (filePath.startsWith('./') || filePath.startsWith('../')) {
    return import(new URL(filePath, APP_ROOT).href)
  }
  return import(filePath)
}

new Ignitor(APP_ROOT, { importer: IMPORTER })
  .tap((app) => {
    app.booting(async () => {
      await import('#start/env')
    })
    exitOnSignal(app)
  })
  .ace()
  // NOTE: `slice`, e não `splice`: `config/database.ts` lê o nome do comando em `process.argv`
  .handle(process.argv.slice(2))
  .catch((error) => exitAfterFailure(error, prettyPrintError))
