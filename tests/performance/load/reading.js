import { ask, newBrowser, prepareAccounts } from '../lib/site.js'
import { check, sleep } from 'k6'

/**
 * Quem está lendo enquanto o pico acontece: o feed de quem entrou e, com `MISSIONARY`, a
 * oferta aberta pelo QR code. Em homologação: `READERS=1000`, um pedido por segundo cada.
 */
const READERS = Number(__ENV.READERS ?? 10)
const DURATION = __ENV.DURATION ?? '1m'
const { MISSIONARY } = __ENV

const reading = (flow) => ({
  ...{ executor: 'ramping-vus', exec: flow, startVUs: 0 },
  stages: [
    { duration: '10s', target: READERS },
    { duration: DURATION, target: READERS },
    { duration: '5s', target: 0 },
  ],
})

export const options = {
  setupTimeout: '15m',
  scenarios: { feed: reading('feed'), ...(MISSIONARY ? { offer: reading('offer') } : {}) },
  thresholds: {
    'checks{scenario:feed}': ['rate>=0.995'],
    'http_req_duration{name:feed}': ['p(95)<800', 'p(99)<1500'],
    // Sem nenhuma medida o k6 aprova os limites acima: exige que algo tenha acontecido
    'iterations{scenario:feed}': ['count>0'],
    ...(MISSIONARY && {
      'iterations{scenario:offer}': ['count>0'],
      'checks{scenario:offer}': ['rate>=0.995'],
      'http_req_duration{name:offer}': ['p(95)<1000', 'p(99)<1500'],
    }),
  },
}

export const setup = () => prepareAccounts(READERS)

export function feed(accounts) {
  const { browser, session } = accounts[(__VU - 1) % accounts.length]
  check(ask(browser, 'GET', '/feed', { name: 'feed', session }), {
    'leu o feed': ({ status }) => status === 200,
  })
  sleep(1)
}

export function offer() {
  const path = `/public/missionaries/${MISSIONARY}/donation`
  check(ask(newBrowser(), 'GET', path, { name: 'offer' }), {
    'viu a oferta': ({ status }) => status === 200,
  })
  sleep(1)
}
