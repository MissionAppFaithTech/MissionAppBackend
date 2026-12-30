/**
 * Prova a configuração real do nginx, num container, diante de uma API de mentira que devolve
 * os headers que recebeu. Precisa de Docker e openssl. Rode com `node --test infra/nginx`.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const HERE = import.meta.dirname
const IMAGE = 'nginx:1.31.11-alpine'
const NAME = `missionapp-channel-${randomBytes(4).toString('hex')}`
const PROXY_SECRET = randomBytes(32).toString('hex')

const folder = mkdtempSync(join(tmpdir(), 'missionapp-channel-'))
const [current, next, stranger] = ['current', 'next', 'stranger'].map((name) => join(folder, name))
const mounted = join(folder, 'mounted')

const run = (command, ...args) => execFileSync(command, args, { stdio: 'pipe' }).toString()
const certificates = (...args) => run(join(HERE, 'certificates.sh'), ...args)
const read = (at, name) => ({
  cert: readFileSync(join(at, `${name}.pem`)),
  key: readFileSync(join(at, `${name}.key`)),
})

async function freePort() {
  const server = createTcpServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

let port
let received = 0
const api = createServer((incoming, response) => {
  received += 1
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify(incoming.headers))
})

/** Um pedido pelo nginx: os headers que chegaram à API, ou por que não chegou. */
function ask({
  client = {},
  authority = current,
  headers = {},
  name = 'api.internal',
  path = '/health',
  ...tls
} = {}) {
  return new Promise((resolve) => {
    const ca = readFileSync(join(authority, 'ca.pem'))
    const options = { host: '127.0.0.1', port, path, servername: name, ca, headers }
    const sent = request({ ...options, agent: false, ...client, ...tls }, (response) => {
      let body = ''
      response.on('data', (chunk) => (body += chunk))
      response.on('end', () => {
        const { statusCode: status } = response
        resolve({ status, headers: status === 200 ? JSON.parse(body) : undefined })
      })
    })
    sent.on('error', ({ code }) => resolve({ refused: code }))
    sent.end()
  })
}

/** Troca o que o nginx confere, sem derrubar conexões. */
async function reload() {
  run('docker', 'exec', NAME, 'nginx', '-s', 'reload')
  await sleep(1000)
}

before(async () => {
  for (const authority of [current, next, stranger]) certificates('authority', authority)
  certificates('issue', current, 'api', 'api.internal', 'server')
  certificates('issue', current, 'site', 'site.internal', 'client')
  certificates('issue', current, 'worker', 'worker.internal', 'client')
  certificates('issue', next, 'site', 'site.internal', 'client')
  certificates('issue', stranger, 'site', 'site.internal', 'client')

  run('mkdir', mounted)
  for (const name of ['api.pem', 'api.key']) copyFileSync(join(current, name), join(mounted, name))
  copyFileSync(join(current, 'ca.pem'), join(mounted, 'authorities.pem'))
  chmodSync(mounted, 0o755)
  for (const name of readdirSync(mounted)) chmodSync(join(mounted, name), 0o644)

  api.listen(0, '127.0.0.1')
  await new Promise((resolve) => api.once('listening', resolve))
  port = await freePort()
  run(
    ...['docker', 'run', '-d', '--rm', '--name', NAME, '--network', 'host'],
    // Sem a página padrão da imagem, que abre a porta 80: dois testes ao mesmo tempo a disputariam
    ...['--tmpfs', '/etc/nginx/conf.d'],
    ...['-e', `API_UPSTREAM=127.0.0.1:${api.address().port}`],
    ...['-e', `CHANNEL_LISTEN=127.0.0.1:${port}`, '-e', `PROXY_SHARED_SECRET=${PROXY_SECRET}`],
    ...['-v', `${join(HERE, 'templates')}:/etc/nginx/templates:ro`],
    ...['-v', `${mounted}:/etc/nginx/channel:ro`, IMAGE]
  )
  for (let attempt = 0; attempt < 50; attempt++) {
    const { status } = await ask({ client: read(current, 'site') })
    if (status === 200) return
    await sleep(200)
  }
  throw new Error(run('docker', 'logs', NAME))
})

after(() => {
  api.close()
  run('docker', 'rm', '-f', NAME)
})

test('o site passa, e a API recebe o certificado dele e o segredo do proxy', async () => {
  const { status, headers } = await ask({ client: read(current, 'site') })
  assert.equal(status, 200)
  assert.equal(headers['x-missionapp-proxy-secret'], PROXY_SECRET)
  const certificate = decodeURIComponent(headers['x-missionapp-client-certificate'])
  assert.equal(new X509Certificate(certificate).checkHost('site.internal'), 'site.internal')
})

test('sem certificado, ou com um de outra autoridade, nada chega à API', async () => {
  received = 0
  const answers = [await ask(), await ask({ client: read(stranger, 'site') })]
  for (const { status, refused } of answers) assert.ok(status === 400 || refused, `${status}`)
  assert.equal(received, 0)
})

test('um certificado de servidor não serve para se apresentar como o site', async () => {
  received = 0
  const { status, refused } = await ask({ client: read(current, 'api') })
  assert.ok(status === 400 || refused, `${status}`)
  assert.equal(received, 0)
})

test('as medidas do Prometheus não saem pelo canal do site', async () => {
  received = 0
  const { status } = await ask({ client: read(current, 'site'), path: '/metrics' })
  assert.equal(status, 404)
  assert.equal(received, 0)
})

test('o nome de outro serviço chega à API como ele é, para ela recusar', async () => {
  const { headers } = await ask({ client: read(current, 'worker') })
  const certificate = decodeURIComponent(headers['x-missionapp-client-certificate'])
  assert.equal(new X509Certificate(certificate).checkHost('site.internal'), undefined)
})

test('headers internos enviados de fora são sempre substituídos', async () => {
  const forged = {
    'x-missionapp-client-certificate': 'forjado',
    'x-missionapp-proxy-secret': 'forjado',
    'x-forwarded-for': '203.0.113.9',
    'x-real-ip': '203.0.113.9',
  }
  const { headers } = await ask({ client: read(current, 'worker'), headers: forged })
  assert.equal(headers['x-missionapp-proxy-secret'], PROXY_SECRET)
  assert.ok(!JSON.stringify(headers).includes('forjado'))
  assert.equal(headers['x-forwarded-for'], '127.0.0.1')
  assert.equal(headers['x-real-ip'], '127.0.0.1')
})

test('o site recusa uma API com outro nome ou de outra autoridade', async () => {
  const client = read(current, 'site')
  const wrongName = await ask({ client, name: 'other.internal' })
  assert.equal(wrongName.refused, 'ERR_TLS_CERT_ALTNAME_INVALID')
  const wrongAuthority = await ask({ client, authority: stranger })
  assert.ok(wrongAuthority.refused)
})

test('só TLS 1.3', async () => {
  const { refused } = await ask({ client: read(current, 'site'), maxVersion: 'TLSv1.2' })
  assert.ok(refused)
})

test('a autoridade é trocada sem interromper o site: antiga e nova valem juntas, depois só a nova', async () => {
  const [before_, after_] = [read(current, 'site'), read(next, 'site')]
  const authorities = join(mounted, 'authorities.pem')
  const works = async (client) => {
    const { status } = await ask({ client })
    return status === 200
  }
  assert.deepEqual([await works(before_), await works(after_)], [true, false])

  appendFileSync(authorities, readFileSync(join(next, 'ca.pem')))
  await reload()
  assert.deepEqual([await works(before_), await works(after_)], [true, true])

  copyFileSync(join(next, 'ca.pem'), authorities)
  await reload()
  assert.deepEqual([await works(before_), await works(after_)], [false, true])
})
