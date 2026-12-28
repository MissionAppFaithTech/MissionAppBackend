import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

type Env = Record<string, string>
type StopResult = { code: number | null; signal: NodeJS.Signals | null; ms: number }

/** Prazo de boot: generoso porque vários processos sobem juntos no CI. */
const START_TIMEOUT_MS = 25_000

/** Tempo que o Docker espera entre o SIGTERM e o SIGKILL. */
export const STOP_GRACE_MS = 10_000

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

/** Repete `check` até dar certo ou o prazo acabar. */
export async function eventually(
  check: () => Promise<boolean> | boolean,
  timeoutMs = START_TIMEOUT_MS
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await delay(100)
  }
  return false
}

/** Processo real da aplicação (servidor HTTP ou comando Ace), fora do processo de teste. */
export class AppProcess {
  readonly #child: ChildProcess
  readonly #exited: Promise<[number | null, NodeJS.Signals | null]>
  output = ''

  private constructor(args: string[], env: Env) {
    this.#child = spawn(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--enable-source-maps', ...args],
      { env: { ...process.env, NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    this.#exited = once(this.#child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>
    for (const stream of [this.#child.stdout, this.#child.stderr]) {
      stream?.on('data', (chunk: Buffer) => {
        this.output += chunk.toString()
      })
    }
  }

  static command(name: string, env: Env = {}): AppProcess {
    return new AppProcess(['ace.js', name], env)
  }

  static server(port: number, env: Env = {}): AppProcess {
    return new AppProcess(['bin/server.ts'], { HOST: '127.0.0.1', PORT: String(port), ...env })
  }

  get running(): boolean {
    return this.#child.exitCode === null && this.#child.signalCode === null
  }

  /** Espera um texto na saída do processo. */
  // fallow-ignore-next-line unused-class-member -- usado pelos testes de ciclo de vida, via startServer/startWorker
  async prints(text: string, timeoutMs?: number): Promise<boolean> {
    await eventually(() => !this.running || this.output.includes(text), timeoutMs)
    return this.output.includes(text)
  }

  signal(name: NodeJS.Signals): void {
    this.#child.kill(name)
  }

  /** Espera o fim do processo; `code` e `signal` nulos significam que ele não terminou. */
  async exit(timeoutMs = STOP_GRACE_MS): Promise<StopResult> {
    const startedAt = Date.now()
    const timer = new AbortController()
    const [code, signal] = await Promise.race([
      this.#exited,
      delay<[null, null]>(timeoutMs, [null, null], { signal: timer.signal }),
    ])
    timer.abort()
    return { code, signal, ms: Date.now() - startedAt }
  }

  // fallow-ignore-next-line unused-class-member -- usado pelos testes de ciclo de vida, via startServer/startWorker
  async stop(): Promise<StopResult> {
    this.signal('SIGTERM')
    return this.exit()
  }

  /** Garante que nada sobra: um worker esquecido consumiria as filas de outros testes. */
  // fallow-ignore-next-line unused-class-member -- usado pelos testes de ciclo de vida, via startServer/startWorker
  async kill(): Promise<void> {
    if (!this.running) return
    this.signal('SIGKILL')
    await this.#exited
  }
}
