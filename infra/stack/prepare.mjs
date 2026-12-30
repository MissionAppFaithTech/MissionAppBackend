/**
 * Prepara o ensaio local (ADR-0054): gera senhas, chaves e certificados em `.local`, que o Git ignora.
 * Rodar de novo não troca nada; só completa o que falta.
 *
 *   node infra/stack/prepare.mjs
 */
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const HERE = import.meta.dirname
const LOCAL = process.env.STACK_LOCAL_DIR ?? join(HERE, '.local')
const HOST = 'missionapp.localhost'
const PORT = 8443
const SITE = `https://${HOST}:${PORT}`
const MEDIA = `https://media.${HOST}:${PORT}`

const at = (...parts) => join(LOCAL, ...parts)
const secret = () => randomBytes(32).toString('hex')
const keyRing = (kid) => JSON.stringify({ [kid]: randomBytes(32).toString('base64url') })

/** Só quem criou a pasta entra nela; dentro, os containers precisam conseguir ler. */
mkdirSync(LOCAL, { recursive: true, mode: 0o700 })
chmodSync(LOCAL, 0o700)

function saved(name, create) {
  const file = at(name)
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  // Um segredo que passou a existir depois entra sem trocar os outros
  const values = { ...create(), ...before }
  writeFileSync(file, JSON.stringify(values, null, 2), { mode: 0o600 })
  return values
}

const secrets = saved('secrets.json', () => ({
  database: secret(),
  main: secret(),
  sessions: secret(),
  replay: secret(),
  storage: secret(),
  storageUser: randomBytes(8).toString('hex'),
  vaultRole: randomUUID(),
  vaultSecret: secret(),
  bff: secret(),
  proxy: secret(),
  app: secret(),
  blindIndex: secret(),
  rateLimit: secret(),
  routing: secret(),
  jwt: keyRing('k1'),
  recovery: keyRing('r1'),
  cookies: keyRing('k1'),
  receipts: keyRing('k1'),
  adminPassword: randomBytes(12).toString('base64url'),
  metrics: secret(),
  grafanaPassword: randomBytes(12).toString('base64url'),
  envelope: generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }),
}))

function certificates() {
  const script = join(HERE, '..', 'nginx', 'certificates.sh')
  const run = (env, ...args) =>
    execFileSync(script, args, { env: { ...process.env, ...env }, stdio: 'inherit' })
  const authority = (folder, env = {}) => {
    if (!existsSync(at(folder, 'ca.key'))) run(env, 'authority', at(folder))
  }
  /** Vence em 90 dias: a partir de 30 antes, sai um novo. */
  const issue = (folder, file, name, usage) => {
    const path = at(folder, `${file}.pem`)
    const valid = () => {
      execFileSync('openssl', ['x509', '-checkend', `${30 * 86_400}`, '-noout', '-in', path])
      return true
    }
    try {
      if (existsSync(path) && valid()) return
    } catch {
      // vencendo: emite outro
    }
    run({}, 'issue', at(folder), file, name, usage)
  }

  authority('internal-authority')
  issue('internal-authority', 'api', 'api.internal', 'server')
  issue('internal-authority', 'site', 'site.internal', 'client')
  // Esta autoridade o navegador aceita: só vale para os nomes do ensaio, mesmo se a chave vazar.
  authority('browser-authority', { ONLY_FOR: HOST })
  issue('browser-authority', 'site', HOST, 'server')
  issue('browser-authority', 'media', `media.${HOST}`, 'server')

  const give = (folder, files) => {
    mkdirSync(at(folder), { recursive: true, mode: 0o755 })
    for (const [from, to] of files) {
      copyFileSync(at(from), at(folder, to))
      chmodSync(at(folder, to), 0o644)
    }
  }
  give('channel', [
    ['internal-authority/api.pem', 'api.pem'],
    ['internal-authority/api.key', 'api.key'],
    ['internal-authority/ca.pem', 'authorities.pem'],
  ])
  give('site-channel', [
    ['internal-authority/site.pem', 'site.pem'],
    ['internal-authority/site.key', 'site.key'],
    ['internal-authority/ca.pem', 'ca.pem'],
  ])
  give('edge', [
    ['browser-authority/site.pem', 'site.pem'],
    ['browser-authority/site.key', 'site.key'],
    ['browser-authority/media.pem', 'media.pem'],
    ['browser-authority/media.key', 'media.key'],
  ])
  give('trusted', [
    ['browser-authority/ca.pem', 'ca.pem'],
    // O mesmo arquivo, com a extensão que o Windows reconhece
    ['browser-authority/ca.pem', 'ca.crt'],
  ])
}

/** A impressão digital que o site confere antes de cifrar para a API (ADR-0046). */
const envelopePin = createHash('sha256')
  .update(
    createPublicKey(createPrivateKey(secrets.envelope)).export({ type: 'spki', format: 'der' })
  )
  .digest('hex')

function writeEnv(name, values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`)
  writeFileSync(at(name), `${lines.join('\n')}\n`, { mode: 0o600 })
}

certificates()

/**
 * Para onde vão os avisos. Com `ALERT_EMAIL_TO` no `.env` da API, saem de verdade pela conta do
 * Resend que já está nele; sem, ficam na caixa local do ensaio.
 */
function monitoring() {
  const { ALERT_EMAIL_TO: to, RESEND_API_KEY: key, MAIL_FROM_ADDRESS: from } = process.env
  const real = Boolean(to && key && from)
  const settings = {
    SMTP_HOST: real ? 'smtp.resend.com:587' : 'mailpit:1025',
    SMTP_TLS: real,
    SMTP_AUTH: real
      ? "smtp_auth_username: 'resend'\n  smtp_auth_password_file: /run/monitoring/smtp-password"
      : '',
    ALERT_FROM: real ? `MissionApp <${from}>` : 'MissionApp <avisos@missionapp.localhost>',
    ALERT_TO: to || 'equipe@missionapp.test',
    GROUP_WAIT: process.env.ALERT_GROUP_WAIT ?? '30s',
    GROUP_INTERVAL: process.env.ALERT_GROUP_INTERVAL ?? '1m',
  }
  const template = readFileSync(join(HERE, '..', 'monitoring', 'alertmanager.yml.template'), 'utf8')
  const filled = template.replaceAll(/@([A-Z_]+)@/g, (_match, name) => settings[name])

  mkdirSync(at('monitoring'), { recursive: true, mode: 0o755 })
  const files = {
    'alertmanager.yml': filled,
    'metrics-token': secrets.metrics,
    'grafana-password': secrets.grafanaPassword,
    'smtp-password': real ? key : '',
  }
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(at('monitoring', name), content)
    chmodSync(at('monitoring', name), 0o644)
  }

  // Só a parte pública dos certificados
  mkdirSync(at('certificates'), { recursive: true, mode: 0o755 })
  const watched = {
    'site-publico': 'browser-authority/site.pem',
    'fotos': 'browser-authority/media.pem',
    'api-interno': 'internal-authority/api.pem',
    'site-interno': 'internal-authority/site.pem',
    'autoridade-interna': 'internal-authority/ca.pem',
  }
  for (const [name, from] of Object.entries(watched)) {
    copyFileSync(at(from), at('certificates', `${name}.pem`))
    chmodSync(at('certificates', `${name}.pem`), 0o644)
  }
  return real ? to : 'http://localhost:8025'
}
const alertsGoTo = monitoring()

// O usuário do site fica num arquivo: criado por comando, ele sumiria quando o Dragonfly reiniciasse,
// e nada que o navegador assina voltaria a funcionar.
mkdirSync(at('acl'), { recursive: true, mode: 0o755 })
writeFileSync(
  at('acl', 'users.acl'),
  [
    `USER default ON >${secrets.main} ~* &* +@ALL`,
    `USER site ON >${secrets.replay} ~ma:replay:* +SET +INFO`,
    '',
  ].join('\n'),
  { mode: 0o644 }
)

writeEnv('stack.env', {
  STACK_LOCAL: LOCAL,
  STACK_PORT: PORT,
  STACK_HOST: HOST,
  STACK_DB_PASSWORD: secrets.database,
  STACK_REDIS_PASSWORD: secrets.main,
  STACK_REFRESH_WRITER_PASSWORD: secrets.sessions,
  STACK_S3_ACCESS_KEY: secrets.storageUser,
  STACK_S3_SECRET_KEY: secrets.storage,
  STACK_PROXY_SHARED_SECRET: secrets.proxy,
  STACK_VAULT_ROLE_ID: secrets.vaultRole,
  STACK_VAULT_SECRET_ID: secrets.vaultSecret,
  STACK_ENVELOPE_PIN: envelopePin,
})

writeEnv('api.env', {
  LOG_LEVEL: 'info',
  APP_KEY: secrets.app,
  APP_URL: 'https://api.internal:8443',
  FRONTEND_URL: SITE,
  SESSION_DRIVER: 'cookie',
  KMS_DRIVER: 'vault_transit',
  VAULT_ADDR: 'http://openbao:8200',
  VAULT_ALLOW_INSECURE_HTTP: 'true',
  VAULT_ROLE_ID: secrets.vaultRole,
  VAULT_SECRET_ID: secrets.vaultSecret,
  PII_BLIND_INDEX_KEY: secrets.blindIndex,
  SECURITY_ENVELOPE_PRIVATE_KEY: Buffer.from(secrets.envelope).toString('base64'),
  DB_HOST: 'postgres',
  DB_PORT: 5432,
  DB_USER: 'missionapp',
  DB_PASSWORD: secrets.database,
  DB_DATABASE: 'missionapp',
  REDIS_HOST: 'dragonfly',
  REDIS_PORT: 6379,
  REDIS_PASSWORD: secrets.main,
  REFRESH_WRITER_HOST: 'dragonfly-auth',
  REFRESH_WRITER_PORT: 6379,
  REFRESH_WRITER_PASSWORD: secrets.sessions,
  REFRESH_WRITER_EPOCH: 'stack-1',
  REFRESH_ROUTING_KEY: secrets.routing,
  REFRESH_RECOVERY_KEYS_JSON: secrets.recovery,
  REFRESH_RECOVERY_ACTIVE_KID: 'r1',
  JWT_KEYS_JSON: secrets.jwt,
  JWT_ACTIVE_KID: 'k1',
  JWT_ISSUER: `api.${HOST}`,
  JWT_AUDIENCE: `site.${HOST}`,
  BFF_SHARED_SECRET: secrets.bff,
  SITE_CERTIFICATE_NAME: 'site.internal',
  PROXY_SHARED_SECRET: secrets.proxy,
  AUTH_RATE_LIMIT_KEY: secrets.rateLimit,
  METRICS_TOKEN: secrets.metrics,
  DRIVE_DISK: 's3_public',
  // O mesmo endereço para o navegador e para a API: a assinatura cobre o nome do servidor.
  S3_ENDPOINT: MEDIA,
  S3_REGION: 'us-east-1',
  S3_PUBLIC_BUCKET: 'missionapp-public-assets',
  S3_PRIVATE_BUCKET: 'missionapp-private-docs',
  S3_ACCESS_KEY: secrets.storageUser,
  S3_SECRET_KEY: secrets.storage,
  NODE_EXTRA_CA_CERTS: '/run/trusted/ca.pem',
  ELASTIC_NODE: 'http://elasticsearch:9200',
  MAIL_MAILER: 'resend',
  MAIL_FROM_NAME: 'MissionApp',
  MAIL_FROM_ADDRESS: 'ensaio@missionapp.localhost',
  RESEND_API_KEY: 'ensaio',
  RESEND_BASE_URL: 'http://mail-bridge:4010',
  ADMIN_PASSWORD: secrets.adminPassword,
})

writeEnv('site.env', {
  API_URL: 'https://api.internal:8443',
  API_CLIENT_CERT_FILE: '/run/channel/site.pem',
  API_CLIENT_KEY_FILE: '/run/channel/site.key',
  API_CA_FILE: '/run/channel/ca.pem',
  BFF_SHARED_SECRET: secrets.bff,
  REPLAY_STORE_URL: `redis://site:${secrets.replay}@dragonfly:6379`,
  SESSION_COOKIE_KEYS_JSON: secrets.cookies,
  SESSION_COOKIE_ACTIVE_KID: 'k1',
  SESSION_ACTION_KEYS_JSON: secrets.receipts,
  SESSION_ACTION_ACTIVE_KID: 'k1',
  MEDIA_ORIGINS: MEDIA,
  // O site busca as fotos que redimensiona no mesmo endereço.
  NODE_EXTRA_CA_CERTS: '/run/trusted/ca.pem',
})

console.log(`Pronto em ${LOCAL}.`)
console.log(
  'Senhas do administrador e do Grafana: adminPassword e grafanaPassword, em secrets.json.'
)
console.log(`Avisos: ${alertsGoTo}`)
