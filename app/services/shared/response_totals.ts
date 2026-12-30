/** Rotas que os próprios monitores chamam: contá-las esconderia os erros de verdade. */
const PROBES = /^\/(health|metrics)(\/|$)/

/**
 * Respostas deste processo desde que iniciou, por tipo (`2xx`, `5xx`...). Só o tipo: nenhum
 * endereço nem dado de pessoa entra aqui.
 */
class ResponseTotals {
  readonly #totals = new Map<string, number>()

  add(route: string, status: number): void {
    if (PROBES.test(route)) return
    const type = `${Math.floor(status / 100)}xx`
    this.#totals.set(type, (this.#totals.get(type) ?? 0) + 1)
  }

  entries(): [string, number][] {
    return [...this.#totals]
  }
}

export const responseTotals = new ResponseTotals()
