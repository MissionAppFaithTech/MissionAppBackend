import {
  PASSWORD_WORK_LIMITS,
  PAUSED_RETRY_AFTER_SECONDS,
  SCARCE_MEMORY_FLOWS,
} from '#constants/password_work'
import AuthBusyException from '#exceptions/auth/auth_busy_exception'
import type {
  PasswordFlow,
  PasswordWorkLimits,
  PasswordWorkSnapshot,
} from '#types/services/auth/password_work'
import type { MemoryLevel } from '#types/services/shared/memory_guard'

/**
 * Fila única, por processo, de todo cálculo Argon2id (ADR-0047). Os limites por
 * IP não bastam para proteger a CPU e a memória: muitas redes juntas somam mais
 * trabalho do que um servidor calcula. Aqui o excesso espera pouco ou é recusado
 * antes de calcular, em vez de deixar todos os logins lentos.
 *
 * Quem chama não deve segurar conexão com o PostgreSQL durante a espera: a
 * senha é preparada antes de abrir a transação.
 */
export class PasswordWorkService {
  readonly #limits: PasswordWorkLimits
  readonly #admitted: Record<PasswordFlow, number> = { login: 0, signup: 0, sensitive: 0 }
  readonly #waiting = new Set<() => void>()
  #running = 0

  readonly #memoryLevel: () => MemoryLevel

  constructor(
    limits: PasswordWorkLimits = PASSWORD_WORK_LIMITS,
    memoryLevel: () => MemoryLevel = () => 'normal'
  ) {
    this.#limits = limits
    this.#memoryLevel = memoryLevel
  }

  /**
   * Executa `work` quando houver vaga, em ordem de chegada.
   *
   * @param flow Fluxo que ocupa o lugar.
   * @param work Cálculo a executar; nunca começa se o pedido for recusado,
   *             expirar ou for cancelado na espera.
   * @param signal Cancelamento (cliente desconectado). Depois que o cálculo
   *               começa, o lugar só é liberado no fim dele.
   * @returns O resultado de `work`.
   * @throws {AuthBusyException} Sem lugar, prazo vencido ou pedido cancelado.
   * @example
   * const valid = await passwordWork.run('login', () => argon.verify(hash, plain), signal)
   */
  async run<T>(flow: PasswordFlow, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted || this.#admitted[flow] >= this.#seatsOf(flow)) {
      throw new AuthBusyException()
    }

    this.#admitted[flow] += 1
    try {
      if (this.#running < this.#limits.concurrency) this.#running += 1
      else await this.#waitTurn(signal)

      try {
        return await work()
      } finally {
        this.#release()
      }
    } finally {
      this.#admitted[flow] -= 1
    }
  }

  /**
   * Lugares do fluxo agora. Cada entrada nova guarda uma sessão: com o Dragonfly quase
   * cheio elas cedem espaço às renovações e aos bloqueios. As ações sensíveis não abrem
   * sessão, e algumas as encerram.
   *
   * @throws {AuthBusyException} Entradas paradas por falta de memória.
   */
  #seatsOf(flow: PasswordFlow): number {
    const seats = this.#limits.flows[flow]
    if (flow === 'sensitive') return seats

    const level = this.#memoryLevel()
    if (level === 'paused') throw new AuthBusyException(undefined, PAUSED_RETRY_AFTER_SECONDS)
    return level === 'slow' ? Math.min(seats, SCARCE_MEMORY_FLOWS[flow]) : seats
  }

  /** Quantos cálculos estão em execução e quantos esperam vaga. */
  snapshot(): PasswordWorkSnapshot {
    return { running: this.#running, waiting: this.#waiting.size }
  }

  /** Espera a vez na fila; o prazo ou o cancelamento tiram o pedido dela. */
  #waitTurn(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const leave = () => {
        this.#waiting.delete(enter)
        clearTimeout(timer)
        signal?.removeEventListener('abort', giveUp)
      }
      const enter = () => {
        leave()
        resolve()
      }
      const giveUp = () => {
        leave()
        reject(new AuthBusyException())
      }
      const timer = setTimeout(giveUp, this.#limits.maxWaitMs)

      signal?.addEventListener('abort', giveUp, { once: true })
      this.#waiting.add(enter)
    })
  }

  /** Passa a vaga direto ao próximo da fila; sem ninguém esperando, libera. */
  #release(): void {
    const next = this.#waiting.values().next().value
    if (next) next()
    else this.#running -= 1
  }
}
