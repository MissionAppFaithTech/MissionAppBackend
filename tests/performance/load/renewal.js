import { ask, prepareAccounts } from '../lib/site.js'
import { check, sleep } from 'k6'

/**
 * A primeira onda de renovações: todos entram juntos e, 90 minutos depois, renovam entre 45 e
 * 15 s antes do fim do acesso. `LOSS` é a parte das respostas que se perde e é pedida de novo.
 * Demora pouco mais de 90 minutos. Em homologação: `SESSIONS=10000`.
 */
const SESSIONS = Number(__ENV.SESSIONS ?? 20)
const LOSS = Number(__ENV.LOSS ?? 0.2)

export const options = {
  setupTimeout: '30m',
  scenarios: {
    renewal: {
      ...{ executor: 'per-vu-iterations', vus: SESSIONS, iterations: 1, maxDuration: '100m' },
    },
  },
  thresholds: {
    'checks': ['rate>=0.995'],
    'http_req_duration{name:renewal}': ['p(95)<800', 'p(99)<1500'],
    // Sem nenhuma medida o k6 aprova os limites acima: exige que algo tenha acontecido
    'iterations': [`count==${SESSIONS}`],
  },
}

export const setup = () => prepareAccounts(SESSIONS)

const renew = ({ browser, session }) => {
  const { sub, fid, writerEpoch, generation, refreshToken } = session
  const body = { sub, fid, writerEpoch, generation, refreshToken }
  return ask(browser, 'POST', '/auth/refresh', { name: 'renewal', session, body })
}

export default function (accounts) {
  const account = accounts[__VU - 1]
  const early = 15 + Math.random() * 30
  sleep(Math.max(0, account.session.accessExpiresAt - early - Date.now() / 1000))

  const first = renew(account)
  check(first, { renovou: ({ status }) => status === 200 })
  if (Math.random() >= LOSS) return

  sleep(1 + Math.random() * 4)
  const again = renew(account)
  check(again, {
    'recebeu de novo o mesmo segredo': ({ status }) =>
      status === 200 && again.json('data.refreshToken') === first.json('data.refreshToken'),
  })
}
