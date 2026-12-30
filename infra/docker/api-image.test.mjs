/**
 * Prova a imagem da API como ela roda num servidor: em containers, a partir de um banco vazio.
 *
 *   docker build -t missionapp-api .
 *   node --test infra/docker/api-image.test.mjs
 */
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const IMAGE = process.env.API_IMAGE ?? 'missionapp-api'
const RUN = `missionapp-image-${randomBytes(4).toString('hex')}`
const containers = []

const docker = (...args) => execFileSync('docker', args, { stdio: 'pipe' }).toString().trim()

/** Como `docker`, mas devolve o código de saída em vez de falhar. */
const outcomeOf = (...args) =>
  new Promise((resolve) => {
    execFile('docker', args, (error, stdout, stderr) =>
      resolve({ code: error ? error.code : 0, output: stdout + stderr })
    )
  })

const secret = () => randomBytes(32).toString('hex')
const keyRing = (kid) => JSON.stringify({ [kid]: randomBytes(32).toString('base64url') })
const passwords = { database: secret(), main: secret(), sessions: secret() }
const envelopeKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()

/** Só o que uma instalação de produção define; o resto vem da imagem. */
const SETTINGS = {
  LOG_LEVEL: 'info',
  APP_URL: 'https://api.internal',
  FRONTEND_URL: 'https://missionapp.localhost',
  SESSION_DRIVER: 'cookie',
  APP_KEY: secret(),
  FINANCIAL_DATA_ENCRYPTION_KEY: secret(),
  PII_ENCRYPTION_KEY: secret(),
  PII_BLIND_INDEX_KEY: secret(),
  SECURITY_ENVELOPE_PRIVATE_KEY: Buffer.from(envelopeKey).toString('base64'),
  DB_HOST: 'database',
  DB_PORT: '5432',
  DB_USER: 'missionapp',
  DB_PASSWORD: passwords.database,
  DB_DATABASE: 'missionapp',
  REDIS_HOST: 'main',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: passwords.main,
  REFRESH_WRITER_HOST: 'sessions',
  REFRESH_WRITER_PORT: '6379',
  REFRESH_WRITER_PASSWORD: passwords.sessions,
  REFRESH_WRITER_EPOCH: 'image-1',
  REFRESH_ROUTING_KEY: secret(),
  REFRESH_RECOVERY_KEYS_JSON: keyRing('r1'),
  REFRESH_RECOVERY_ACTIVE_KID: 'r1',
  JWT_KEYS_JSON: keyRing('k1'),
  JWT_ACTIVE_KID: 'k1',
  JWT_ISSUER: 'missionapp-api',
  JWT_AUDIENCE: 'missionapp-bff',
  BFF_SHARED_SECRET: secret(),
  SITE_CERTIFICATE_NAME: 'site.internal',
  PROXY_SHARED_SECRET: secret(),
  AUTH_RATE_LIMIT_KEY: secret(),
  DRIVE_DISK: 's3_public',
  S3_ENDPOINT: 'http://storage:9000',
  S3_REGION: 'us-east-1',
  S3_PUBLIC_BUCKET: 'public-assets',
  S3_PRIVATE_BUCKET: 'private-docs',
  S3_ACCESS_KEY: 'image-test',
  S3_SECRET_KEY: secret(),
  ELASTIC_NODE: 'http://search:9200',
  MAIL_MAILER: 'resend',
  MAIL_FROM_NAME: 'MissionApp',
  MAIL_FROM_ADDRESS: 'noreply@missionapp.dev',
  RESEND_API_KEY: secret(),
}

const envArgs = (settings) => Object.entries(settings).flatMap((pair) => ['-e', pair.join('=')])
/** As mesmas restrições da instalação: disco só de leitura e nenhum privilégio. */
const HARDENED = ['--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL']
const API = ['--network', RUN, ...HARDENED, '--security-opt', 'no-new-privileges']

function start(name, ...args) {
  const container = `${RUN}-${name}`
  containers.push(container)
  docker('run', '-d', '--name', container, '--network-alias', name, ...args)
  return container
}

const startApi = (name, ...command) => start(name, ...API, ...envArgs(SETTINGS), IMAGE, ...command)

async function eventually(check, what, container) {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(250)
  }
  const { output } = container ? await outcomeOf('logs', '--tail', '30', container) : { output: '' }
  assert.fail(`${what}\n${output}`)
}

/** Encerra como o Docker faz numa troca de versão, e devolve o código de saída. */
function stop(container) {
  docker('stop', container)
  return docker('inspect', '-f', '{{.State.ExitCode}}', container)
}

const migrate = () =>
  outcomeOf(
    ...['run', '--rm', ...API, ...envArgs(SETTINGS), IMAGE],
    ...['node', 'ace.js', 'migration:run', '--force', '--no-schema-generate']
  )

const DRAGONFLY = 'docker.dragonflydb.io/dragonflydb/dragonfly:v1.39.0'

before(async () => {
  docker('network', 'create', RUN)
  const database = start(
    ...['database', '--network', RUN, '-e', 'POSTGRES_USER=missionapp'],
    ...['-e', `POSTGRES_PASSWORD=${passwords.database}`, 'postgres:19.0-alpine3.23']
  )
  for (const name of ['main', 'sessions']) {
    start(
      ...[name, '--network', RUN, DRAGONFLY, `--requirepass=${passwords[name]}`],
      ...['--maxmemory=256m', '--proactor_threads=1', '--dbfilename='],
      ...(name === 'main' ? ['--default_lua_flags=allow-undeclared-keys'] : [])
    )
  }
  // NOTE: `-h`: durante a preparação o PostgreSQL só responde pelo socket
  const ready = ['exec', database, 'pg_isready', '-h', '127.0.0.1', '-U', 'missionapp']
  await eventually(async () => (await outcomeOf(...ready)).code === 0, 'banco fora do ar', database)
})

after(() => {
  if (containers.length > 0) docker('rm', '-f', '-v', ...containers)
  docker('network', 'rm', RUN)
})

test('a imagem não leva segredos, testes nem ferramentas, e não roda como root', async () => {
  const look =
    'ls -a; ls -a tests infra bruno 2>/dev/null; command -v npm pnpm corepack yarn; id -u'
  const { output } = await outcomeOf('run', '--rm', IMAGE, 'sh', '-c', look)
  const lines = output.split('\n').filter(Boolean)

  assert.equal(lines.at(-1), '1000')
  for (const name of ['bin', 'node_modules', 'ace.js']) assert.ok(lines.includes(name), name)
  for (const name of lines)
    assert.doesNotMatch(name, /^\.env|^tests|\.(key|pem)$|\/(npm|pnpm|corepack|yarn)$/)
})

test('leva os textos e as imagens dos e-mails: sem um deles, nenhum e-mail sai', async () => {
  const resources = join(import.meta.dirname, '..', '..', 'resources')
  const files = readdirSync(resources, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(resources, join(entry.parentPath, entry.name)))
  const list = 'cd resources && find . -type f'
  const { output } = await outcomeOf('run', '--rm', IMAGE, 'sh', '-c', list)

  assert.deepEqual(output.trim().split('\n').sort(), files.map((file) => `./${file}`).sort())
})

test('sem a configuração, o servidor recusa iniciar', async () => {
  const { code } = await outcomeOf('run', '--rm', ...API, IMAGE)
  assert.notEqual(code, 0)
})

test('as migrations criam o banco, e rodar de novo não faz nada', async () => {
  const first = await migrate()
  assert.equal(first.code, 0, first.output.slice(-1500))
  const again = await migrate()
  assert.equal(again.code, 0, again.output.slice(-1500))
  assert.match(again.output, /Already up to date/i)
})

test('o servidor atende e encerra sem cortar ninguém', async () => {
  const server = startApi('api')
  const probe = `fetch('http://127.0.0.1:3333/health/ready').then(async (r) => {
    console.log(r.status, await r.text()) })`
  const ask = () => outcomeOf('exec', server, 'node', '-e', probe)

  await eventually(async () => (await ask()).output.startsWith('200'), 'não ficou pronto', server)

  assert.match((await ask()).output, /"publicPages":"up"/)
  assert.equal(stop(server), '0')
})

test('a mesma imagem roda os workers, que também encerram bem', async () => {
  const worker = startApi('worker', 'node', 'ace.js', 'queue:workers')
  const listening = async () => (await outcomeOf('logs', worker)).output.includes('escutando fila')

  await eventually(listening, 'o worker não começou', worker)

  assert.equal(stop(worker), '0')
})
