import { once } from 'node:events'
import { createServer } from 'node:net'

/**
 * Portas que o sistema não entrega sozinho: a partir da 32768, qualquer conexão que sai da máquina
 * pode ocupar uma que acabou de ser liberada, antes de o servidor do teste abrir nela.
 */
const FIRST = 20_000
const LAST = 32_000

// NOTE: começo sorteado: outra execução na mesma máquina dificilmente usa as mesmas
let next = FIRST + Math.floor(Math.random() * (LAST - FIRST))

async function isFree(port: number): Promise<boolean> {
  const server = createServer()
  try {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
  } catch {
    return false
  }
  server.close()
  await once(server, 'close')
  return true
}

/**
 * Uma porta livre, que nenhum outro teste desta execução vai receber.
 *
 * @example
 * const port = await freePort()
 */
export async function freePort(): Promise<number> {
  for (let attempt = FIRST; attempt < LAST; attempt++) {
    const port = next
    next = next + 1 < LAST ? next + 1 : FIRST
    if (await isFree(port)) return port
  }
  throw new Error('nenhuma porta livre')
}
