/**
 * Depois de reiniciar, o Dragonfly principal não sabe quais pedidos assinados já foram
 * usados: a janela deles é de 60 s, mais 5 s de diferença entre relógios (ADR-0051).
 */
export const SIGNED_REQUESTS_WAIT_SECONDS = 65
