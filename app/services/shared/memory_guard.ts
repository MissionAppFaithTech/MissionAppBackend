import { MEMORY_LEVELS, MEMORY_RELEASE } from '#constants/memory_guard'
import type { MemoryLevel, MemoryProbe } from '#types/services/shared/memory_guard'
import { settleAll } from '#utils/settle_all'
import logger from '@adonisjs/core/services/logger'

const rankOf = (level: MemoryLevel) => MEMORY_LEVELS.findIndex((entry) => entry.level === level)
const levelAt = (ratio: number) => MEMORY_LEVELS.find(({ from }) => ratio >= from)!.level

/**
 * Protege a memória dos dois Dragonfly (ADR-0050). Cheios, eles recusariam escritas, e
 * uma renovação ou um bloqueio de conta não pode ser recusado: antes disso, as entradas
 * novas param.
 */
export class MemoryGuard {
  readonly #probes: Record<string, MemoryProbe>
  readonly #now: () => number
  #level: MemoryLevel = 'normal'
  #lowSince?: number
  /** Última ocupação conhecida de cada instância, de 0 a 1. */
  readonly #ratios = new Map<string, number>()
  /** Instâncias sem medida: um aviso por queda, e não um por tentativa. */
  readonly #silent = new Set<string>()

  constructor(probes: Record<string, MemoryProbe>, now: () => number = () => performance.now()) {
    this.#probes = probes
    this.#now = now
  }

  /** O nível que vale agora. */
  get level(): MemoryLevel {
    return this.#level
  }

  /** O que pode esperar deve esperar. */
  get postponing(): boolean {
    return rankOf(this.level) <= rankOf('postpone')
  }

  /** Mede as instâncias e atualiza o nível; quem não responde fica com a última medida. */
  async measure(): Promise<void> {
    await settleAll(Object.entries(this.#probes).map((entry) => this.#read(...entry)))
    this.#update(Math.max(0, ...this.#ratios.values()))
  }

  async #read(instance: string, probe: MemoryProbe): Promise<void> {
    try {
      const { used, max } = await probe()
      if (max <= 0) throw new Error('instância sem limite de memória')
      this.#ratios.set(instance, used / max)
      this.#silent.delete(instance)
    } catch (error) {
      if (this.#silent.has(instance)) return
      this.#silent.add(instance)
      logger.warn({ err: error, event: 'memory_not_measured', instance }, 'memory not measured')
    }
  }

  #update(ratio: number): void {
    if (ratio >= MEMORY_RELEASE.below) this.#lowSince = undefined
    else this.#lowSince ??= this.#now()

    const measured = levelAt(ratio)
    const released =
      this.#lowSince !== undefined && this.#now() - this.#lowSince >= MEMORY_RELEASE.afterMs
    if (this.postponing && !released && rankOf(measured) >= rankOf(this.#level)) return
    if (measured === this.#level) return

    logger.warn(
      { event: 'memory_level_changed', from: this.#level, to: measured, ratio },
      'memory level changed'
    )
    this.#level = measured
  }
}
