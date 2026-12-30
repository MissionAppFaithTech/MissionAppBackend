import { check } from 'k6'
import http from 'k6/http'

/** A API responde e diz que está pronta. */
export const options = {
  ...{ vus: 1, iterations: 5 },
  thresholds: { checks: ['rate==1'], http_req_duration: ['p(95)<500'] },
}

export default function () {
  const response = http.get(`${__ENV.BASE_URL ?? 'http://127.0.0.1:3333'}/health/ready`)
  check(response, { 'pronta para receber pedidos': ({ status }) => status === 200 })
}
