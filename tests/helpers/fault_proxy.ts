import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'

type Mode = 'forward' | 'freeze'

/**
 * Proxy TCP na frente de um serviço real (PostgreSQL, Dragonfly...), para simular
 * quedas sem parar containers: só o processo que aponta para ele é afetado.
 *
 * - `refuse()`: conexão recusada, como um serviço parado.
 * - `freeze()`: aceita e nunca responde, como uma rede travada.
 * - `restore()`: volta a encaminhar, na mesma porta.
 */
export class FaultProxy {
  readonly #target: { host: string; port: number }
  readonly #sockets = new Set<Socket>()
  #server: Server | null = null
  #mode: Mode = 'forward'
  #port = 0

  private constructor(target: { host: string; port: number }) {
    this.#target = target
  }

  static async start(target: { host: string; port: number }): Promise<FaultProxy> {
    const proxy = new FaultProxy(target)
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
    this.#port = (server.address() as AddressInfo).port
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
    client.pipe(upstream)
    upstream.pipe(client)
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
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
