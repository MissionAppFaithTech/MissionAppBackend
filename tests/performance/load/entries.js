import { newBrowser, prepareAccounts, signIn, signUp } from '../lib/site.js'
import { check } from 'k6'
import exec from 'k6/execution'

/**
 * O minuto de pico de um domingo: logins e cadastros chegando ao mesmo tempo, num ritmo que
 * não diminui quando a API demora. Em homologação: `RATE=8000` (por minuto, em cada fluxo).
 */
const RATE = Number(__ENV.RATE ?? 60)
const DURATION = __ENV.DURATION ?? '1m'
/** Cada conta entra no máximo algumas vezes: há um limite por e-mail. */
const ACCOUNTS = Number(__ENV.ACCOUNTS ?? Math.ceil(RATE / 4))

const arrivals = (flow) => ({
  ...{ executor: 'constant-arrival-rate', exec: flow, duration: DURATION },
  ...{ rate: RATE, timeUnit: '1m', preAllocatedVUs: Math.ceil(RATE / 10) + 5, maxVUs: RATE + 5 },
})

export const options = {
  setupTimeout: '15m',
  scenarios: { login: arrivals('login'), signup: arrivals('signup') },
  thresholds: {
    'checks{scenario:login}': ['rate>=0.995'],
    'checks{scenario:signup}': ['rate>=0.995'],
    'http_req_duration{name:login}': ['p(95)<2000', 'p(99)<5000'],
    'http_req_duration{name:signup}': ['p(95)<2000', 'p(99)<5000'],
    // Sem nenhuma medida o k6 aprova os limites acima: exige que algo tenha acontecido
    'iterations{scenario:login}': ['count>0'],
    'iterations{scenario:signup}': ['count>0'],
    // Um pedido que o gerador deixou de enviar invalida a medição
    'dropped_iterations': ['count==0'],
  },
}

export const setup = () => prepareAccounts(ACCOUNTS)

export async function login(accounts) {
  const account = accounts[exec.scenario.iterationInTest % accounts.length]
  const response = await signIn(newBrowser(), account)
  check(response, { entrou: ({ status }) => status === 200 })
}

export async function signup() {
  const { response } = await signUp(newBrowser())
  check(response, { 'criou a conta': ({ status }) => status === 201 })
}
