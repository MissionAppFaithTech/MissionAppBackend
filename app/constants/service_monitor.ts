/** De quanto em quanto tempo cada Dragonfly é conferido (ADR-0051). */
export const SERVICE_CHECK_INTERVAL_MS = 2_000

/** Três falhas neste intervalo: fora do ar. Três respostas seguidas: de volta. */
export const SERVICE_DOWN = { failures: 3, withinMs: 5_000, successesToReturn: 3 } as const

/** Fora do ar por este tempo, alguém precisa ser avisado. */
export const SERVICE_DOWN_ALERT_MS = 10_000

/** Lento por este tempo seguido também. */
export const SERVICE_SLOW = { fromMs: 100, forMs: 60_000 } as const

/** De quanto em quanto tempo as medidas vão para o log. */
export const SERVICE_MEASURES_INTERVAL_MS = 60_000
