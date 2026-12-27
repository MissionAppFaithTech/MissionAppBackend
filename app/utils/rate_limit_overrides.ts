import { PACE_POLICIES, WINDOW_POLICIES } from '#constants/rate_limit'
import type { PacePolicyName, WindowPolicyName } from '#constants/rate_limit'
import type { RateLimitOverrides } from '#types/services/shared/rate_limit'

const OVERRIDE_PATTERN = /^([a-z_]+)=(\d+):(\d+)$/

const isPace = (name: string): name is PacePolicyName => Object.hasOwn(PACE_POLICIES, name)
const isWindow = (name: string): name is WindowPolicyName => Object.hasOwn(WINDOW_POLICIES, name)

/** Os dois números da entrada, inteiros a partir de 1. */
function parseEntry(item: string): { name: string; first: number; second: number } {
  const match = OVERRIDE_PATTERN.exec(item)
  const [first, second] = [Number(match?.[2]), Number(match?.[3])]
  if (!match || Math.min(first, second) < 1 || !Number.isSafeInteger(first * second)) {
    throw new Error(`RATE_LIMIT_OVERRIDES: entrada inválida "${item}"`)
  }
  return { name: match[1], first, second }
}

function overrideOf(item: string): RateLimitOverrides {
  const { name, first, second } = parseEntry(item)
  if (isWindow(name)) return { [name]: { limit: first, windowSeconds: second } }
  if (!isPace(name)) throw new Error(`RATE_LIMIT_OVERRIDES: política desconhecida "${name}"`)
  if (second > first) {
    throw new Error(`RATE_LIMIT_OVERRIDES: reserva maior que o ritmo em "${item}"`)
  }
  return { [name]: { perMinute: first, burst: second } }
}

/**
 * Lê `RATE_LIMIT_OVERRIDES`: `nome=porMinuto:reserva` para as políticas de ritmo
 * e `nome=limite:segundos` para as de janela, separadas por vírgula. Falha no
 * boot com nome desconhecido, zero ou reserva maior que o ritmo: um limite
 * digitado errado não pode virar um limite desligado.
 *
 * @param raw Valor bruto da variável; ausente ou vazio não troca nada.
 * @returns Valores trocados, por política.
 * @throws {Error} Entrada malformada ou fora do intervalo.
 * @example
 * parseRateLimitOverrides('login_ip=8000:100,login_email=10:300')
 * // { login_ip: { perMinute: 8000, burst: 100 }, login_email: { limit: 10, windowSeconds: 300 } }
 */
export function parseRateLimitOverrides(raw: string | undefined): RateLimitOverrides {
  const items = (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return Object.assign({}, ...items.map(overrideOf)) as RateLimitOverrides
}
