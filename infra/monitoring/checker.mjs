/**
 * Mede o que a API não enxerga (ADR-0055): se o site responde e até quando valem os certificados.
 * Lê só a parte pública deles, em `/certificates/<nome>.pem`.
 */
import { X509Certificate } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'

const FOLDER = process.env.CERTIFICATES_DIR ?? '/certificates'
const SITE = process.env.SITE_STATUS_URL ?? 'http://site:3000/api/status'

function certificates() {
  return readdirSync(FOLDER)
    .filter((file) => file.endsWith('.pem'))
    .map((file) => {
      const { validTo } = new X509Certificate(readFileSync(join(FOLDER, file)))
      const name = basename(file, '.pem')
      return `missionapp_certificate_expires_at_seconds{name="${name}"} ${Date.parse(validTo) / 1000}`
    })
}

async function siteIsUp() {
  try {
    const response = await fetch(SITE, { signal: AbortSignal.timeout(5_000) })
    await response.arrayBuffer()
    return response.ok
  } catch {
    return false
  }
}

const server = createServer(async (_request, response) => {
  try {
    const lines = [
      '# TYPE missionapp_site_up gauge',
      `missionapp_site_up ${Number(await siteIsUp())}`,
      '# TYPE missionapp_certificate_expires_at_seconds gauge',
      ...certificates(),
    ]
    response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' })
    response.end(`${lines.join('\n')}\n`)
  } catch (error) {
    console.error(error.message)
    response.writeHead(500).end()
  }
})
// NOTE: não `PORT`: a imagem da API, em que ele roda, já define a dela
server.listen(Number(process.env.CHECKER_PORT ?? 9400))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
