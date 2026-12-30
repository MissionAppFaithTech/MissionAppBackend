/**
 * Contagens deste processo desde a última leitura (ADR-0051), levadas ao log por
 * `ServiceMeasures`. Só nomes fixos do código entram aqui, nunca dados de pessoas.
 */
class ServiceCounters {
  #counts = new Map<string, number>()

  add(name: string): void {
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1)
  }

  /** @returns O que foi contado, e recomeça do zero. */
  take(): Record<string, number> {
    const counted = Object.fromEntries(this.#counts)
    this.#counts.clear()
    return counted
  }
}

export const serviceCounters = new ServiceCounters()
