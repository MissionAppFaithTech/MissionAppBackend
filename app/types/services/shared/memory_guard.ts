/**
 * Situação da memória do Dragonfly: `warning` só avisa, `postpone` adia o que pode
 * esperar, `slow` contém as entradas novas e `paused` as recusa.
 */
export type MemoryLevel = 'normal' | 'warning' | 'postpone' | 'slow' | 'paused'

/** Memória em uso e limite de uma instância, em bytes. */
export type MemoryUsage = { used: number; max: number }

/** Mede uma instância. */
export type MemoryProbe = () => Promise<MemoryUsage>
