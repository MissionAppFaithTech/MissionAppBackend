const {
  createPublicKey,
  publicEncrypt,
  constants,
  randomBytes,
  randomUUID,
  createCipheriv,
} = require('crypto')

const base64url = (value) => Buffer.from(value).toString('base64url')

/**
 * Cifra um formulário como o navegador faria (JWE RSA-OAEP-256 + A256GCM, ADR-0046), para
 * as rotas que só o servidor do site pode chamar (ADR-0050). Quem está entrando prende o
 * formulário à chave do navegador; quem já entrou, à sessão.
 */
async function seal(bru, { purpose, data, boundTo = bru.getEnvVar('browser_key') }) {
  const response = await bru.sendRequest({
    method: 'GET',
    url: `${bru.getEnvVar('base_url')}/api/v1/security/envelope-key`,
  })
  const { kid, jwk } = response.data.data.envelopeKey
  const now = Math.floor(Date.now() / 1000)
  const content = { purpose, boundTo, jti: randomUUID(), iat: now, exp: now + 300, data }

  const [key, iv] = [randomBytes(32), randomBytes(12)]
  const header = base64url(
    JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid, typ: 'missionapp-pii+jwe' })
  )
  const wrappedKey = publicEncrypt(
    {
      key: createPublicKey({ key: jwk, format: 'jwk' }),
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    key
  )
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(header))
  const text = Buffer.concat([cipher.update(JSON.stringify(content)), cipher.final()])
  return [header, wrappedKey, iv, text, cipher.getAuthTag()]
    .map((part) => (typeof part === 'string' ? part : base64url(part)))
    .join('.')
}

module.exports = { seal }
