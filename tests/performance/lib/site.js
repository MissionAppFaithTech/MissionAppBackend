import http from 'k6/http'
import { fail } from 'k6'

/**
 * Faz o k6 agir como o servidor do site: segredo do canal, chave do navegador e formulários
 * cifrados (ADR-0046, ADR-0050). O alvo é sempre um ambiente de testes nosso.
 */
const BASE_URL = `${__ENV.BASE_URL ?? 'http://127.0.0.1:3333'}/api/v1`
/** `ONE_IP=1`: todos atrás de um endereço só, como na rede de uma igreja. */
const ONE_IP = __ENV.ONE_IP === '1'

const encoder = new TextEncoder()
const random = (size) => crypto.getRandomValues(new Uint8Array(size))
const pick = (max) => Math.floor(Math.random() * max)

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function base64url(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]]
    text += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]
    if (b !== undefined) text += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]
    if (c !== undefined) text += ALPHABET[c & 63]
  }
  return text
}

function fromBase64url(text) {
  const bytes = []
  let [held, bits] = [0, 0]
  for (const char of text) {
    held = (held << 6) | ALPHABET.indexOf(char)
    bits += 6
    if (bits < 8) continue
    bits -= 8
    bytes.push((held >> bits) & 255)
  }
  return bytes
}

/** Um valor DER: tipo, tamanho e conteúdo. */
function der(type, content) {
  const size = content.length
  if (size < 128) return [type, size, ...content]
  if (size < 256) return [type, 0x81, size, ...content]
  return [type, 0x82, size >> 8, size & 255, ...content]
}
const integer = (bytes) => der(0x02, bytes[0] & 0x80 ? [0, ...bytes] : bytes)

const RSA_ALGORITHM = [48, 13, 6, 9, 42, 134, 72, 134, 247, 13, 1, 1, 1, 5, 0]

/** NOTE: o k6 2.4 não cifra com uma chave RSA importada como JWK; como SPKI, sim. */
function importKey({ n, e }) {
  const numbers = [...integer(fromBase64url(n)), ...integer(fromBase64url(e))]
  const spki = der(0x30, [...RSA_ALGORITHM, ...der(0x03, [0, ...der(0x30, numbers)])])
  const algorithm = { name: 'RSA-OAEP', hash: 'SHA-256' }
  return crypto.subtle.importKey('spki', new Uint8Array(spki).buffer, algorithm, false, ['encrypt'])
}

/** A chave pública da API, uma vez por usuário virtual. */
let known
async function envelopeKey() {
  if (known) return known
  const { kid, jwk } = http
    .get(`${BASE_URL}/security/envelope-key`, { headers: channel(newBrowser()) })
    .json('data.envelopeKey')
  known = { kid, key: await importKey(jwk) }
  return known
}

async function seal(browser, purpose, data) {
  const { kid, key } = await envelopeKey()
  const now = Math.floor(Date.now() / 1000)
  const content = JSON.stringify({
    ...{ purpose, boundTo: browser.key, data },
    ...{ jti: crypto.randomUUID(), iat: now, exp: now + 300 },
  })
  const header = base64url(
    encoder.encode(
      JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid, typ: 'missionapp-pii+jwe' })
    )
  )
  const [secret, iv] = [random(32), random(12)]
  const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, secret)
  const aes = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt'])
  const additionalData = encoder.encode(header)
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData },
      aes,
      encoder.encode(content)
    )
  )
  const [text, tag] = [sealed.slice(0, -16), sealed.slice(-16)]
  return [header, ...[new Uint8Array(wrapped), iv, text, tag].map(base64url)].join('.')
}

/** Um navegador novo: o vínculo, a chave e o endereço de quem o usa. */
export function newBrowser() {
  const ip = ONE_IP ? '203.0.113.7' : `10.${pick(256)}.${pick(256)}.${1 + pick(254)}`
  return { binding: base64url(random(32)), key: base64url(random(32)), ip }
}

const channel = ({ binding, key, ip }) => ({
  'content-type': 'application/json',
  'x-client-type': 'web',
  'x-missionapp-bff-secret': __ENV.BFF_SHARED_SECRET ?? fail('informe BFF_SHARED_SECRET'),
  'x-missionapp-client-ip': ip,
  'x-missionapp-browser-binding': binding,
  'x-missionapp-browser-key': key,
})

/** Pedido do site; `name` agrupa as medidas, para nenhum dado de pessoa virar rótulo. */
export function ask(browser, method, path, { name = path, session, body } = {}) {
  const headers = channel(browser)
  if (session) {
    headers.authorization = `Bearer ${session.accessToken}`
    headers['x-missionapp-context'] = session.contextId
  }
  return http.request(method, `${BASE_URL}${path}`, body && JSON.stringify(body), {
    headers,
    tags: { name },
  })
}

const digits = (size) => Array.from({ length: size }, () => pick(10)).join('')

/** Cadastra um apoiador, que já sai com uma sessão. */
export async function signUp(browser) {
  const username = `carga_${base64url(random(9)).replace(/\W/g, '0').toLowerCase()}`
  const [email, password] = [`${username}@load.test`, `Aa1!${base64url(random(12))}`]
  const secret = {
    ...{ email, password, passwordConfirmation: password },
    phoneNumber: `+55219${digits(8)}`,
  }
  const encryptedEnvelope = await seal(browser, 'account.signup', secret)
  const body = { fullName: 'Pessoa de Teste', username, gender: 'FEMALE', encryptedEnvelope }
  return { response: ask(browser, 'POST', '/accounts', { name: 'signup', body }), email, password }
}

export async function signIn(browser, { email, password }) {
  const encryptedEnvelope = await seal(browser, 'auth.login', { login: email, password })
  return ask(browser, 'POST', '/auth/login', { name: 'login', body: { encryptedEnvelope } })
}

/** O que uma entrada devolveu, para os próximos pedidos dela. */
function sessionOf(response) {
  const { accessToken, refreshToken, session } = response.json('data')
  return { ...session, accessToken, refreshToken }
}

/** Cria `count` contas com sessão, antes da medição. */
export async function prepareAccounts(count) {
  const accounts = []
  while (accounts.length < count) {
    const browser = newBrowser()
    const { response, email, password } = await signUp(browser)
    if (response.status !== 201) fail(`cadastro respondeu ${response.status}: ${response.body}`)
    accounts.push({ browser, email, password, session: sessionOf(response) })
  }
  return accounts
}
