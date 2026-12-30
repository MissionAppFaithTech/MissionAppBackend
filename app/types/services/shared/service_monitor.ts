/** O que um Dragonfly conta sobre si. */
export type DragonflyVitals = {
  uptimeSeconds: number
  usedMemory: number
  maxMemory: number
  /** Chaves descartadas por falta de memória. */
  evictedKeys: number
  /** Escritas recusadas por falta de memória. */
  refusedWrites: number
  connections: number
}

export type VitalsProbe = () => Promise<DragonflyVitals>
