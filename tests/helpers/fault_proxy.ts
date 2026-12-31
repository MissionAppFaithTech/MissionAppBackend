import { freePort } from '#tests/helpers/free_port'
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import type { Server, Socket } from 'node:net'

type Mode = 'forward' | 'freeze'

/**
 * Proxy TCP na frente de um serviço real (PostgreSQL, Dragonfly...), para simular
 * quedas sem parar containers: só o processo que aponta para ele é afetado.
 *
 * - `refuse()`: conexão recusada, como um serviço parado.
 * - `freeze()`: aceita e nunca responde, como uma rede travada.
 * - `thaw()`: a rede volta sem perder nada, com as mesmas conexões.
 * - `restore()`: volta a encaminhar, na mesma porta, com conexões novas.
 */
export class FaultProxy {
  readonly #target: { host: string; port: number }
  readonly #sockets = new Set<Socket>()
  readonly #pairs = new Set<readonly [Socket, Socket]>()
  #server: Server | null = null
  #mode: Mode = 'forward'
  readonly #port: number

  private constructor(target: { host: string; port: number }, port: number) {
    this.#target = target
    this.#port = port
  }

  static async start(target: { host: string; port: number }): Promise<FaultProxy> {
    const proxy = new FaultProxy(target, await freePort())
    await proxy.#listen()
    return proxy
  }

  get port(): number {
    return this.#port
  }

  async refuse(): Promise<void> {
    const server = this.#server
    this.#server = null
    if (server) {
      const closed = once(server, 'close')
      server.close()
      this.#dropConnections()
      await closed
    }
  }

  // fallow-ignore-next-line unused-class-member -- usado pelos testes de ciclo de vida, via proxyFor
  async freeze(): Promise<void> {
    this.#mode = 'freeze'
    for (const socket of this.#sockets) socket.unpipe()
    if (!this.#server) await this.#listen()
  }

  /** As conexões de antes continuam de onde pararam; as abertas no meio são cortadas. */
  thaw(): void {
    this.#mode = 'forward'
    const kept = new Set([...this.#pairs].flat())
    for (const socket of this.#sockets) if (!kept.has(socket)) socket.destroy()
    for (const [client, upstream] of this.#pairs) this.#join(client, upstream)
  }

  // fallow-ignore-next-line unused-class-member -- usado pelos testes de ciclo de vida, via proxyFor
  async restore(): Promise<void> {
    this.#mode = 'forward'
    // NOTE: as conexões congeladas perderam bytes; quem usa o serviço reconecta
    this.#dropConnections()
    if (!this.#server) await this.#listen()
  }

  async #listen(): Promise<void> {
    const server = createServer((client) => this.#accept(client))
    server.listen(this.#port, '127.0.0.1')
    await once(server, 'listening')
    this.#server = server
  }

  #accept(client: Socket): void {
    this.#track(client)
    if (this.#mode === 'freeze') {
      client.resume()
      return
    }
    const upstream = connect(this.#target)
    this.#track(upstream)
    const pair = [client, upstream] as const
    this.#pairs.add(pair)
    this.#join(client, upstream)
    client.on('close', () => {
      this.#pairs.delete(pair)
      upstream.destroy()
    })
    upstream.on('close', () => client.destroy())
  }

  #join(client: Socket, upstream: Socket): void {
    client.pipe(upstream)
    upstream.pipe(client)
  }

  #track(socket: Socket): void {
    this.#sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => this.#sockets.delete(socket))
  }

  #dropConnections(): void {
    for (const socket of this.#sockets) socket.destroy()
  }
}
