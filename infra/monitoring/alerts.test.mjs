/**
 * Prova os avisos (ADR-0055) do começo ao fim, com o Prometheus e o Alertmanager de verdade: uma
 * medida muda, e o e-mail chega. As medidas vêm de um arquivo, e a caixa é local. Precisa de Docker
 * e openssl. Rode com `node --test infra/monitoring`.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const HERE = import.meta.dirname
const PROMETHEUS = 'prom/prometheus:v3.16.0'
const RUN = `missionapp-alerts-${randomBytes(4).toString('hex')}`
const folder = mkdtempSync(join(tmpdir(), 'missionapp-alerts-'))
const local = join(folder, 'local')
const containers = []

const docker = (...args) => execFileSync('docker', args, { stdio: 'pipe' }).toString().trim()
const mount = (from, to) => ['-v', `${from}:${to}:ro`]

function start(name, ...args) {
  const container = `${RUN}-${name}`
  containers.push(container)
  docker('run', '-d', '--name', container, '--network', RUN, '--network-alias', name, ...args)
  return container
}

/** O que a API de mentira mede. O nginx entrega o arquivo como está. */
function measure(services) {
  const lines = Object.entries(services).map(
    ([service, up]) => `missionapp_service_up{service="${service}"} ${up}`
  )
  writeFileSync(join(folder, 'api', 'metrics'), `${lines.join('\n')}\n`)
}

let mailbox
async function message(subject) {
  const deadline = Date.now() + 80_000
  while (Date.now() < deadline) {
    const list = await (await fetch(`${mailbox}/api/v1/messages`)).json()
    const found = list.messages.find((sent) => sent.Subject === subject)
    if (found) return (await fetch(`${mailbox}/api/v1/message/${found.ID}`)).json()
    await sleep(500)
  }
  const list = await (await fetch(`${mailbox}/api/v1/messages`)).json()
  const logs = docker('logs', '--tail', '15', `${RUN}-alertmanager`)
  assert.fail(`não chegou "${subject}": ${list.messages.map((sent) => sent.Subject)}\n${logs}`)
}

before(async () => {
  mkdirSync(join(folder, 'api'), { mode: 0o755 })
  // Os mesmos arquivos do ensaio, com esperas curtas
  execFileSync('node', [join(HERE, '..', 'stack', 'prepare.mjs')], {
    env: {
      ...process.env,
      STACK_LOCAL_DIR: local,
      ALERT_EMAIL_TO: '',
      ALERT_GROUP_WAIT: '1s',
      ALERT_GROUP_INTERVAL: '5s',
    },
  })
  writeFileSync(
    join(folder, 'api.conf'),
    'server { listen 3333; default_type text/plain; root /data; }\n'
  )
  measure({ database: 1, main: 1 })

  docker('network', 'create', RUN)
  const mailpit = start('mailpit', '-p', '127.0.0.1::8025', 'axllent/mailpit:v1.35.0')
  mailbox = `http://${docker('port', mailpit, '8025').split('\n')[0]}`
  start(
    ...['api', ...mount(join(folder, 'api'), '/data')],
    ...[...mount(join(folder, 'api.conf'), '/etc/nginx/conf.d/default.conf')],
    'nginx:1.31.11-alpine'
  )
  start(
    ...['alertmanager'],
    ...mount(join(local, 'monitoring', 'alertmanager.yml'), '/etc/alertmanager/alertmanager.yml'),
    ...mount(join(HERE, 'email.tmpl'), '/etc/alertmanager/email.tmpl'),
    'prom/alertmanager:v0.35.0'
  )
  start(
    ...['prometheus'],
    ...mount(join(HERE, 'prometheus.yml'), '/etc/prometheus/prometheus.yml'),
    ...mount(join(HERE, 'alerts.yml'), '/etc/prometheus/alerts.yml'),
    ...mount(join(local, 'monitoring', 'metrics-token'), '/run/monitoring/metrics-token'),
    PROMETHEUS
  )
})

after(() => {
  if (containers.length > 0) docker('rm', '-f', '-v', ...containers)
  docker('network', 'rm', RUN)
})

test('cada aviso toca logo depois do seu limite, e não antes', () => {
  const promtool = ['run', '--rm', '--entrypoint', 'promtool', ...mount(HERE, '/rules'), PROMETHEUS]
  const output = docker(...promtool, 'test', 'rules', '/rules/alerts.test.yml')
  assert.match(output, /SUCCESS/)
})

test('um serviço para: chega um e-mail em português, e outro quando ele volta', async () => {
  await sleep(16_000)
  measure({ database: 0, main: 1 })

  const down = await message('[MissionApp] O PostgreSQL não responde')
  assert.equal(down.To[0].Address, 'equipe@missionapp.test')
  assert.match(down.Text, /PRECISA DE ATENÇÃO/)
  assert.match(down.Text, /Desde: \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/)
  assert.match(down.Text, /O que fazer: Veja o container, o disco e as conexões/)
  assert.match(down.Text, /Guia: docs\/operations\/outages-and-sessions\.md/)
  assert.match(down.HTML, /<h2[^>]*>O PostgreSQL não responde<\/h2>/)

  measure({ database: 1, main: 1 })
  const back = await message('[MissionApp] Resolvido: O PostgreSQL não responde')
  assert.match(back.Text, /RESOLVIDO/)
  assert.doesNotMatch(back.Text, /PRECISA DE ATENÇÃO/)
})

test('o conferente mede o site e a validade dos certificados', async () => {
  let status = 200
  const site = createServer((_request, response) => response.writeHead(status).end('{}'))
  site.listen(0, '127.0.0.1')
  await new Promise((resolve) => site.once('listening', resolve))
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  const checker = spawn('node', [join(HERE, 'checker.mjs')], {
    env: {
      PATH: process.env.PATH,
      CHECKER_PORT: port,
      PORT: '3333',
      CERTIFICATES_DIR: join(local, 'certificates'),
      SITE_STATUS_URL: `http://127.0.0.1:${site.address().port}/api/status`,
    },
  })
  try {
    await sleep(700)
    const read = async () => (await fetch(`http://127.0.0.1:${port}/metrics`)).text()
    const healthy = await read()
    assert.match(healthy, /^missionapp_site_up 1$/m)
    const expiry = Number(/expires_at_seconds\{name="site-publico"\} (\d+)/.exec(healthy)[1])
    const days = (expiry - Date.now() / 1000) / 86_400
    assert.ok(days > 89 && days <= 90, `${days} dias`)

    status = 502
    assert.match(await read(), /^missionapp_site_up 0$/m)
    site.closeAllConnections()
    await new Promise((resolve) => site.close(resolve))
    assert.match(await read(), /^missionapp_site_up 0$/m)
  } finally {
    checker.kill()
    site.close()
  }
})
