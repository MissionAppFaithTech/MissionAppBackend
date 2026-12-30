/**
 * Prova a entrada dos visitantes (ADR-0054) num nginx de verdade, diante de um site de mentira que
 * devolve o que recebeu. Nada aqui usa o Dragonfly: estes limites valem com ele fora do ar.
 * Precisa de Docker e openssl. Rode com `node --test infra/nginx`.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { createServer, get as getPlain } from 'node:http'
import { connect as connectHttp2 } from 'node:http2'
import { Agent, request } from 'node:https'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const HERE = import.meta.dirname
const IMAGE = 'nginx:1.31.11-alpine'
const NAME = `missionapp-edge-${randomBytes(4).toString('hex')}`
const HOST = 'missionapp.localhost'

const folder = mkdtempSync(join(tmpdir(), 'missionapp-edge-'))
const mounted = join(folder, 'mounted')
const run = (command, ...args) => execFileSync(command, args, { stdio: 'pipe' }).toString()

async function freePort() {
  const server = createTcpServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const listen = async (server) => {
  server.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  return server.address().port
}

const echo = (name) =>
  createServer((incoming, response) => {
    incoming.resume()
    response.setHeader('content-type', 'application/json')
    if (incoming.url === '/regras') {
      response.setHeader('content-security-policy', 'x'.repeat(10_000))
    }
    response.end(JSON.stringify({ name, url: incoming.url, headers: incoming.headers }))
  })
const site = echo('site')
const media = echo('media')

const ports = {}
const agent = new Agent({ keepAlive: true, maxSockets: 50 })

/** Um pedido de um endereço (127.0.0.0/8 é todo desta máquina). */
function ask(path, { from = '127.0.0.1', method = 'GET', headers = {}, host = HOST, body } = {}) {
  return new Promise((resolve) => {
    const sent = request(
      {
        ...{ host: '127.0.0.1', port: ports.https, servername: host, localAddress: from },
        ...{ path, method, agent, ca: readFileSync(join(folder, 'authority', 'ca.pem')) },
        headers: { host: `${host}:${ports.https}`, ...headers },
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () =>
          resolve({ status: response.statusCode, headers: response.headers, text })
        )
      }
    )
    sent.on('error', (error) => resolve({ refused: error.code }))
    sent.end(body)
  })
}

/** Muitos pedidos de uma vez, e quantos de cada resposta voltaram. */
async function flood(count, path, options) {
  const answers = []
  await Promise.allSettled(
    Array.from({ length: count }, async () => answers.push(await ask(path, options)))
  )
  return {
    passed: answers.filter(({ status }) => status === 200).length,
    refused: answers.filter(({ status }) => status === 429),
    total: answers.length,
  }
}

/**
 * O mesmo, por HTTP/2, como os navegadores: custa pouco por pedido, e até uma máquina lenta passa
 * do limite.
 */
async function floodMultiplexed(count, path, from) {
  const session = connectHttp2(`https://${HOST}:${ports.https}`, {
    ca: readFileSync(join(folder, 'authority', 'ca.pem')),
    ...{ host: '127.0.0.1', servername: HOST, localAddress: from },
  })
  const answers = []
  const one = () =>
    new Promise((resolve, reject) => {
      const stream = session.request({ ':path': path })
      const answer = { text: '' }
      stream.on('response', (headers) => Object.assign(answer, { headers }))
      stream.on('data', (chunk) => (answer.text += chunk))
      stream.on('end', () =>
        resolve(answers.push({ status: answer.headers[':status'], ...answer }))
      )
      stream.on('error', reject)
      stream.end()
    })
  let left = count
  const lane = async () => {
    while (left-- > 0) await one()
  }
  await Promise.allSettled(Array.from({ length: 100 }, lane))
  session.close()
  return {
    passed: answers.filter(({ status }) => status === 200).length,
    refused: answers.filter(({ status }) => status === 429),
    total: answers.length,
  }
}

before(async () => {
  const certificates = (...args) => run(join(HERE, 'certificates.sh'), ...args)
  certificates('authority', join(folder, 'authority'))
  certificates('issue', join(folder, 'authority'), 'site', HOST, 'server')
  certificates('issue', join(folder, 'authority'), 'media', `media.${HOST}`, 'server')
  run('mkdir', mounted)
  for (const name of ['site', 'media']) {
    for (const end of ['pem', 'key']) {
      copyFileSync(join(folder, 'authority', `${name}.${end}`), join(mounted, `${name}.${end}`))
    }
  }
  for (const name of readdirSync(mounted)) chmodSync(join(mounted, name), 0o644)
  chmodSync(mounted, 0o755)

  ports.site = await listen(site)
  ports.media = await listen(media)
  ports.https = await freePort()
  ports.http = await freePort()
  const settings = {
    SITE_HOST: HOST,
    SITE_UPSTREAM: `127.0.0.1:${ports.site}`,
    MEDIA_HOST: `media.${HOST}`,
    MEDIA_UPSTREAM: `127.0.0.1:${ports.media}`,
    EDGE_HTTPS_LISTEN: `127.0.0.1:${ports.https}`,
    EDGE_HTTP_LISTEN: `127.0.0.1:${ports.http}`,
    EDGE_PUBLIC_PORT: `:${ports.https}`,
    EDGE_HSTS_SECONDS: '300',
  }
  run(
    ...['docker', 'run', '-d', '--name', NAME, '--network', 'host'],
    // Sem a página padrão da imagem, que abre a porta 80: dois testes ao mesmo tempo a disputariam
    ...['--tmpfs', '/etc/nginx/conf.d'],
    ...Object.entries(settings).flatMap((pair) => ['-e', pair.join('=')]),
    ...['-v', `${join(HERE, 'edge')}:/etc/nginx/templates:ro`],
    ...['-v', `${mounted}:/etc/nginx/edge:ro`, IMAGE]
  )
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await ask('/', { from: '127.0.0.9' })).status === 200) return
    await sleep(200)
  }
  throw new Error(run('docker', 'logs', NAME))
})

after(() => {
  agent.destroy()
  site.close()
  media.close()
  run('docker', 'rm', '-f', NAME)
})

test('o site recebe o endereço de quem visita, e não o que a pessoa declarou', async () => {
  const lies = {
    'x-real-ip': '203.0.113.7',
    'x-forwarded-for': '203.0.113.7',
    'forwarded': 'for=1',
  }
  const { text } = await ask('/explore?q=a%20b', { from: '127.0.0.21', headers: lies })
  const { name, url, headers } = JSON.parse(text)

  assert.equal(name, 'site')
  assert.equal(url, '/explore?q=a%20b')
  assert.equal(headers['x-real-ip'], '127.0.0.21')
  assert.equal(headers['x-forwarded-for'], '127.0.0.21')
  assert.equal(headers['x-forwarded-proto'], 'https')
  assert.equal(headers.host, `${HOST}:${ports.https}`)
  assert.equal(headers.forwarded, undefined)
})

test('uma página com muitas regras de script abre: os headers dela passam de 4 KB', async () => {
  const { status, headers } = await ask('/regras')
  assert.equal(status, 200)
  assert.equal(headers['content-security-policy'].length, 10_000)
})

test('headers internos vindos de fora não passam', async () => {
  const internal = {
    'x-missionapp-client-ip': '203.0.113.7',
    'x-missionapp-bff-secret': 'chute',
    'x-missionapp-shared-read': '1',
    'x-middleware-subrequest': 'proxy',
  }
  const { headers } = JSON.parse((await ask('/', { headers: internal })).text)
  for (const name of Object.keys(internal)) assert.equal(headers[name], undefined, name)
})

test('sem HTTPS, só redireciona', async () => {
  const { status, location } = await new Promise((resolve) =>
    getPlain(
      { host: '127.0.0.1', port: ports.http, path: '/explore', headers: { host: HOST } },
      (response) => {
        response.resume()
        resolve({ status: response.statusCode, location: response.headers.location })
      }
    )
  )
  assert.equal(status, 308)
  assert.equal(location, `https://${HOST}:${ports.https}/explore`)
})

test('um domínio que não é nosso não chega ao site', async () => {
  const { refused, status } = await ask('/', { host: 'outro.example' })
  assert.ok(refused || status === 421, `${refused} ${status}`)
})

test('fotos vão ao armazenamento com o endereço que foi assinado, e aceitam arquivos grandes', async () => {
  const body = Buffer.alloc(6 * 1024 * 1024)
  const { status, text } = await ask('/bucket/foto?X-Amz-Signature=1', {
    ...{ host: `media.${HOST}`, method: 'PUT', body },
  })
  assert.equal(status, 200)
  const { name, headers } = JSON.parse(text)
  assert.equal(name, 'media')
  assert.equal(headers.host, `media.${HOST}:${ports.https}`)
})

test('uma igreja inteira no mesmo endereço abre o site de uma vez', async () => {
  const { passed, total } = await flood(500, '/', { from: '127.0.0.31' })
  assert.equal(passed, total)
})

test('uma enxurrada de um endereço é recusada, sem atrapalhar os outros', async () => {
  const start = performance.now()
  const flooding = floodMultiplexed(10_000, '/', '127.0.0.32')
  await sleep(300)
  const neighbour = await flood(50, '/', { from: '127.0.0.33' })
  const flooded = await flooding
  const seconds = (performance.now() - start) / 1000
  assert.ok(flooded.refused.length > 0, `${flooded.passed} passaram em ${seconds} s`)
  assert.ok(flooded.passed >= 500)
  assert.equal(neighbour.passed, 50)

  const { headers, text } = flooded.refused[0]
  assert.equal(headers['retry-after'], '5')
  assert.match(headers['content-type'], /text\/html/)
  assert.match(text, /Tente novamente/)
})

test('entrar e cadastrar têm limite menor, e a recusa vem no formato do site', async () => {
  for (const [index, path] of ['/api/auth/login', '/api/auth/signup'].entries()) {
    const options = { from: `127.0.0.${41 + index}`, method: 'POST' }
    const { passed, refused, total } = await flood(600, path, options)
    assert.ok(passed >= 100 && passed < total, `${path}: ${passed} de ${total}`)

    const { headers, text } = refused[0]
    assert.equal(headers['retry-after'], '5')
    assert.match(headers['content-type'], /application\/json/)
    assert.deepEqual(JSON.parse(text), {
      message: 'Muitas tentativas. Tente novamente em instantes.',
      code: 'E_TOO_MANY_REQUESTS',
      retryAfterSeconds: 5,
    })
  }
})

test('ler e curtir não gastam o limite de quem entra', async () => {
  const from = '127.0.0.51'
  assert.ok((await flood(600, '/api/auth/login', { from, method: 'POST' })).refused.length > 0)
  assert.equal((await ask('/explore', { from })).status, 200)
})

test('os arquivos do site não têm limite', async () => {
  const { passed, total } = await flood(3000, '/_next/static/app.js', { from: '127.0.0.61' })
  assert.equal(passed, total)
})

test('um corpo grande demais é recusado antes de chegar ao site', async () => {
  const { status, refused } = await ask('/api/posts', {
    ...{ method: 'POST', body: Buffer.alloc(3 * 1024 * 1024) },
  })
  assert.ok(status === 413 || refused, `${status}`)
})

test('com o site fora do ar, a pessoa vê um aviso, e o log não guarda o código do link', async () => {
  site.closeAllConnections()
  await new Promise((resolve) => site.close(resolve))

  const page = await ask('/reset-password?token=segredo-do-link')
  assert.equal(page.status, 503)
  assert.match(page.text, /Tente novamente/)
  const data = await ask('/api/status')
  assert.equal(data.status, 503)
  assert.equal(JSON.parse(data.text).code, 'E_SERVICE_UNAVAILABLE')

  const logs = execFileSync('sh', ['-c', `docker logs --tail 50 ${NAME} 2>&1`]).toString()
  assert.match(logs, /reset-password/)
  assert.doesNotMatch(logs, /segredo-do-link/)
})
