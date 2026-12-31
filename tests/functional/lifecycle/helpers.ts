import { AppProcess, eventually } from '#tests/helpers/app_process'
import { FaultProxy } from '#tests/helpers/fault_proxy'
import { freePort } from '#tests/helpers/free_port'
import { refreshWriterConnection } from '#config/redis'
import env from '#start/env'

/** Serviço externo, com as variáveis que levam o processo até o proxy dele. */
type Dependency = 'postgres' | 'dragonfly' | 'writer' | 'elasticsearch' | 'storage'

const PORTS = { http: 80, https: 443 }

function targetOf(url: string) {
  const { hostname, port, protocol } = new URL(url)
  return {
    host: hostname,
    port: Number(port) || (protocol === 'https:' ? PORTS.https : PORTS.http),
  }
}

const DEPENDENCIES: Record<
  Dependency,
  { target(): { host: string; port: number }; env(port: number): Record<string, string> }
> = {
  postgres: {
    target: () => ({ host: env.get('DB_HOST'), port: env.get('DB_PORT') }),
    env: (port) => ({ DB_HOST: '127.0.0.1', DB_PORT: String(port) }),
  },
  dragonfly: {
    target: () => ({ host: env.get('REDIS_HOST'), port: env.get('REDIS_PORT') }),
    env: (port) => ({ REDIS_HOST: '127.0.0.1', REDIS_PORT: String(port) }),
  },
  writer: {
    target: () => ({
      host: String(refreshWriterConnection.host),
      port: Number(refreshWriterConnection.port),
    }),
    env: (port) => ({ REFRESH_WRITER_HOST: '127.0.0.1', REFRESH_WRITER_PORT: String(port) }),
  },
  elasticsearch: {
    target: () => targetOf(env.get('ELASTIC_NODE')),
    env: (port) => ({ ELASTIC_NODE: `http://127.0.0.1:${port}` }),
  },
  storage: {
    target: () => targetOf(env.get('S3_ENDPOINT')),
    env: (port) => ({ S3_ENDPOINT: `http://127.0.0.1:${port}` }),
  },
}

type Cleanup = (callback: () => Promise<void>) => void

/** Processos ao mesmo tempo: mais que isso, o boot de um atrasa o prazo do outro. */
const PARALLEL_CASES = 4

/**
 * Executa os casos de um teste em paralelo, cada um com os próprios processos, e
 * só falha no fim, com o nome de todos os que falharam.
 */
export async function eachCase<Case>(
  cases: readonly Case[],
  nameOf: (item: Case) => string,
  run: (item: Case, cleanup: Cleanup) => Promise<void>
): Promise<void> {
  const pending = [...cases]
  const failures: string[] = []

  const work = async (): Promise<void> => {
    for (let item = pending.shift(); item !== undefined; item = pending.shift()) {
      const cleanups: (() => Promise<void>)[] = []
      try {
        await run(item, (callback) => cleanups.push(callback))
      } catch (error) {
        failures.push(`${nameOf(item)}: ${error instanceof Error ? error.message : String(error)}`)
      }
      for (const cleanup of cleanups.reverse()) await cleanup()
    }
  }
  await Promise.allSettled(Array.from({ length: PARALLEL_CASES }, work))

  if (failures.length > 0) throw new Error(`\n${failures.join('\n')}`)
}

/** Proxy na frente de um serviço, removido no fim do teste. */
export async function proxyFor(dependency: Dependency, cleanup: Cleanup) {
  const { target, env: envFor } = DEPENDENCIES[dependency]
  const proxy = await FaultProxy.start(target())
  cleanup(() => proxy.refuse())
  return { proxy, env: envFor(proxy.port) }
}

/** KMS configurado num endereço em que ninguém responde. */
export async function unreachableKms(): Promise<Record<string, string>> {
  return {
    KMS_DRIVER: 'vault_transit',
    VAULT_ADDR: `http://127.0.0.1:${await freePort()}`,
    VAULT_TOKEN: 'token-inexistente',
  }
}

type States = Record<string, 'up' | 'down'>
type Health = { status: number; functions?: States; checks?: States } | null

/** Servidor HTTP real num processo próprio, encerrado no fim do teste. */
export async function startServer(cleanup: Cleanup, extraEnv: Record<string, string> = {}) {
  const port = await freePort()
  const app = AppProcess.server(port, extraEnv)
  cleanup(() => app.kill())

  /** `null` quando não há resposta em 5 s, o prazo comum de uma sonda. */
  const health = async (probe: 'live' | 'ready'): Promise<Health> => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health/${probe}`, {
        signal: AbortSignal.timeout(5000),
      })
      const body = (await response.json()) as { functions?: States; checks?: States }
      const { functions, checks } = body
      return { status: response.status, ...(functions ? { functions } : {}), checks }
    } catch {
      return null
    }
  }
  /** Falha com a saída do processo se ele morrer antes de responder o esperado. */
  const becomes = async (probe: 'live' | 'ready', status: number, timeoutMs?: number) => {
    const reached = await eventually(async () => {
      const result = await health(probe)
      return !app.running || result?.status === status
    }, timeoutMs)
    if (!app.running) throw new Error(`o servidor encerrou sozinho: ${app.output.slice(0, 1500)}`)
    return reached
  }

  return { app, port, health, becomes }
}

/** Worker real num processo próprio, encerrado no fim do teste. */
export function startWorker(
  command: string,
  cleanup: Cleanup,
  extraEnv: Record<string, string> = {}
) {
  const app = AppProcess.command(command, extraEnv)
  cleanup(() => app.kill())
  return { app, listening: (timeoutMs?: number) => app.prints('escutando fila', timeoutMs) }
}
