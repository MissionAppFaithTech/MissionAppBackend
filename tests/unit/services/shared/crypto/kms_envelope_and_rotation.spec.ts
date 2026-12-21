import { AwsKmsAdapter } from '#services/shared/crypto/kms/aws_kms_adapter'
import { CachingKeyManagementProvider } from '#services/shared/crypto/kms/caching_key_management_provider'
import { KmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_envelope_cipher'
import { LocalEnvKmsAdapter } from '#services/shared/crypto/kms/local_env_kms_adapter'
import { VaultTransitKmsAdapter } from '#services/shared/crypto/kms/vault_transit_kms_adapter'
import { test } from '@japa/runner'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEK_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const KEK_V2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
const PII_V1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
const PII_V2 = '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0'

function flipLastByteBase64Url(b64url: string): string {
  const buf = Buffer.from(b64url, 'base64url')
  buf[buf.length - 1] ^= 0x01
  return buf.toString('base64url')
}

test.group('KMS Envelope Encryption, OpenBao/Vault, AWS KMS & Adversarial Tampering', () => {
  test('LocalEnvKmsAdapter suporta envelope encryption, rotação sem downtime, aposentadoria e Unicode/vazio', async ({
    assert,
  }) => {
    const kmsV1 = new LocalEnvKmsAdapter({
      financial: { activeKey: KEK_V1, previousKeys: [] },
      pii: { activeKey: PII_V1, previousKeys: [] },
    })
    const cipherV1 = new KmsEnvelopeCipher(kmsV1)

    const tokenV1 = await cipherV1.seal(
      'financial',
      'financial_config',
      'm-1',
      'pixKey',
      'doacoes@missao.org'
    )
    assert.match(tokenV1, /^kms:v1:[0-9a-f]{8}:/)
    assert.notInclude(tokenV1, 'doacoes@missao.org')
    assert.isFalse(cipherV1.needsReencryption('financial', tokenV1))
    assert.equal(
      await cipherV1.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV1),
      'doacoes@missao.org'
    )

    // String vazia e Unicode complexo (emoji, acentos, RTL) fazem round-trip exato
    for (const edge of ['', 'São Paulo — 🕊️ مرحبا', 'kms:v1:spoofed:literal:text']) {
      const sealed = await cipherV1.seal('pii', 'user', 'u-edge', 'email', edge)
      assert.isTrue(KmsEnvelopeCipher.isStrictKmsToken(sealed))
      assert.equal(await cipherV1.open('pii', 'user', 'u-edge', 'email', sealed), edge)
    }

    // Troca de AAD (outro missionário, outro campo, outra entidade ou outro domínio) falha fechado
    await assert.rejects(() =>
      cipherV1.open('financial', 'financial_config', 'm-2', 'pixKey', tokenV1)
    )
    await assert.rejects(() =>
      cipherV1.open('financial', 'financial_config', 'm-1', 'agency', tokenV1)
    )
    await assert.rejects(() => cipherV1.open('financial', 'other_entity', 'm-1', 'pixKey', tokenV1))
    await assert.rejects(() => cipherV1.open('pii', 'financial_config', 'm-1', 'pixKey', tokenV1))

    // Fase 1 da rotação: KEK_V2 ativa + KEK_V1 em previousKeys
    const kmsRotating = new LocalEnvKmsAdapter({
      financial: { activeKey: KEK_V2, previousKeys: [KEK_V1] },
      pii: { activeKey: PII_V2, previousKeys: [PII_V1] },
    })
    const cipherRotating = new KmsEnvelopeCipher(kmsRotating)

    assert.isTrue(cipherRotating.needsReencryption('financial', tokenV1))
    assert.equal(
      await cipherRotating.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV1),
      'doacoes@missao.org'
    )

    // Re-criptografa com KEK_V2
    const tokenV2 = await cipherRotating.reencrypt(
      'financial',
      'financial_config',
      'm-1',
      'pixKey',
      tokenV1
    )
    assert.isFalse(cipherRotating.needsReencryption('financial', tokenV2))

    // Fase 2 da rotação: aposenta KEK_V1 (removida de previousKeys)
    const kmsV2Only = new LocalEnvKmsAdapter({
      financial: { activeKey: KEK_V2, previousKeys: [] },
      pii: { activeKey: PII_V2, previousKeys: [] },
    })
    const cipherV2Only = new KmsEnvelopeCipher(kmsV2Only)

    assert.equal(
      await cipherV2Only.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV2),
      'doacoes@missao.org'
    )
    await assert.rejects(() =>
      cipherV2Only.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV1)
    )

    kmsV1.close()
    kmsRotating.close()
    kmsV2Only.close()
  })

  test('rejeita bit-flipping em TODOS os segmentos, spoofing de kid, IV != 12B e GCM tag < 16B', async ({
    assert,
  }) => {
    const kms = new LocalEnvKmsAdapter({
      financial: { activeKey: KEK_V1, previousKeys: [] },
      pii: { activeKey: PII_V1, previousKeys: [] },
    })
    const cipher = new KmsEnvelopeCipher(kms)
    const token = await cipher.seal('pii', 'user', 'u-1', 'email', 'alvo@missao.org')
    const parts = token.split(':')
    assert.lengthOf(parts, 7)
    const [prefix, ver, kid, wrappedDek, ivB64, ctB64, tagB64] = parts

    // 1. Spoofing de kid (tentar enganar needsReencryption editando o kid do token)
    const spoofedKid = kid === '00000000' ? '11111111' : '00000000'
    await assert.rejects(
      () =>
        cipher.open(
          'pii',
          'user',
          'u-1',
          'email',
          [prefix, ver, spoofedKid, wrappedDek, ivB64, ctB64, tagB64].join(':')
        ),
      /Divergência de kid/
    )

    // 2. Bit-flipping em wrappedDek, IV, ciphertext e tag
    const dekParts = wrappedDek.split('.')
    const tamperedDek = [
      dekParts[0],
      dekParts[1],
      flipLastByteBase64Url(dekParts[2]),
      dekParts[3],
    ].join('.')
    await assert.rejects(() =>
      cipher.open(
        'pii',
        'user',
        'u-1',
        'email',
        [prefix, ver, kid, tamperedDek, ivB64, ctB64, tagB64].join(':')
      )
    )
    await assert.rejects(() =>
      cipher.open(
        'pii',
        'user',
        'u-1',
        'email',
        [prefix, ver, kid, wrappedDek, flipLastByteBase64Url(ivB64), ctB64, tagB64].join(':')
      )
    )
    await assert.rejects(() =>
      cipher.open(
        'pii',
        'user',
        'u-1',
        'email',
        [prefix, ver, kid, wrappedDek, ivB64, flipLastByteBase64Url(ctB64), tagB64].join(':')
      )
    )
    await assert.rejects(() =>
      cipher.open(
        'pii',
        'user',
        'u-1',
        'email',
        [prefix, ver, kid, wrappedDek, ivB64, ctB64, flipLastByteBase64Url(tagB64)].join(':')
      )
    )

    // 3. IV curto (8B) e tag truncada (8B) rejeitados fail-closed
    const shortIv = randomBytes(8).toString('base64url')
    const shortTag = Buffer.from(tagB64, 'base64url').subarray(0, 8).toString('base64url')
    await assert.rejects(
      () =>
        cipher.open(
          'pii',
          'user',
          'u-1',
          'email',
          [prefix, ver, kid, wrappedDek, shortIv, ctB64, tagB64].join(':')
        ),
      /Parâmetros AES-GCM inválidos/
    )
    await assert.rejects(
      () =>
        cipher.open(
          'pii',
          'user',
          'u-1',
          'email',
          [prefix, ver, kid, wrappedDek, ivB64, ctB64, shortTag].join(':')
        ),
      /Parâmetros AES-GCM inválidos/
    )

    // 4. LocalEnvKmsAdapter também rejeita IV != 12B ou tag != 16B no wrappedDek
    const shortDekTag = [dekParts[0], dekParts[1], dekParts[2], shortTag].join('.')
    await assert.rejects(
      () => kms.decryptDataKey('pii', shortDekTag),
      /Parâmetros AES-GCM inválidos/
    )
    const shortDekIv = [dekParts[0], shortIv, dekParts[2], dekParts[3]].join('.')
    await assert.rejects(
      () => kms.decryptDataKey('pii', shortDekIv),
      /Parâmetros AES-GCM inválidos/
    )

    // 5. Token `kms:v1:` malformado não cai em fallback legado
    await assert.rejects(
      () => cipher.open('pii', 'user', 'u-1', 'email', 'kms:v1:not-valid-envelope'),
      /Token KMS malformado/
    )
  })

  test('VaultTransitKmsAdapter (OpenBao/Vault): AppRole + K8s auth, derived context, rotação v1->v2, 403 re-auth e 429 retry', async ({
    assert,
  }) => {
    const keys: Record<
      string,
      { version: number; derived: boolean; secrets: Map<number, Buffer> }
    > = {
      'missionapp-financial': {
        version: 1,
        derived: true,
        secrets: new Map([[1, randomBytes(32)]]),
      },
      'missionapp-pii': {
        version: 1,
        derived: false,
        secrets: new Map([[1, randomBytes(32)]]),
      },
    }

    let validToken = 'hvs.initial-token'
    let appRoleLogins = 0
    let k8sLogins = 0
    let transientFailures = 1
    let forceExpireTokenOnce = false

    const server = createServer((req, res) => {
      let rawBody = ''
      req.on('data', (chunk) => {
        rawBody += chunk
      })
      req.on('end', () => {
        const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
        const url = req.url ?? ''

        if (url === '/v1/auth/approle/login') {
          if (body.role_id === 'my-role' && body.secret_id === 'my-secret') {
            appRoleLogins += 1
            validToken = `hvs.approle-token-${appRoleLogins}`
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ auth: { client_token: validToken, lease_duration: 600 } }))
            return
          }
          res.writeHead(400)
          res.end(JSON.stringify({ errors: ['invalid approle credentials'] }))
          return
        }

        if (url === '/v1/auth/kubernetes/login') {
          if (body.role === 'missionapp-api' && body.jwt === 'k8s-projected-jwt-token') {
            k8sLogins += 1
            validToken = `hvs.k8s-token-${k8sLogins}`
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ auth: { client_token: validToken, lease_duration: 600 } }))
            return
          }
          res.writeHead(403)
          res.end()
          return
        }

        if (forceExpireTokenOnce) {
          forceExpireTokenOnce = false
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ errors: ['permission denied'] }))
          return
        }

        if (req.headers['x-vault-token'] !== validToken) {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ errors: ['invalid token'] }))
          return
        }

        if (transientFailures > 0 && url.includes('/datakey/')) {
          transientFailures -= 1
          res.writeHead(429, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ errors: ['rate limit exceeded'] }))
          return
        }

        const keyMetaMatch = /^\/v1\/transit\/keys\/([^/]+)$/.exec(url)
        if (req.method === 'GET' && keyMetaMatch) {
          const entry = keys[decodeURIComponent(keyMetaMatch[1])]
          if (!entry) {
            res.writeHead(404)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              data: {
                latest_version: entry.version,
                derived: entry.derived,
                supports_encryption: true,
                supports_decryption: true,
              },
            })
          )
          return
        }

        const datakeyMatch = /^\/v1\/transit\/datakey\/plaintext\/([^/]+)$/.exec(url)
        if (req.method === 'POST' && datakeyMatch) {
          const entry = keys[decodeURIComponent(datakeyMatch[1])]
          if (entry.derived && !body.context) {
            res.writeHead(400)
            res.end(JSON.stringify({ errors: ['context required for derived key'] }))
            return
          }
          const dek = randomBytes(32)
          const iv = randomBytes(12)
          const master = entry.secrets.get(entry.version)!
          const cipher = createCipheriv('aes-256-gcm', master, iv)
          cipher.setAAD(Buffer.from(String(body.context ?? ''), 'utf8'))
          const ct = Buffer.concat([cipher.update(dek), cipher.final()])
          const tag = cipher.getAuthTag()
          const wrapped = Buffer.concat([iv, tag, ct]).toString('base64')
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              data: {
                plaintext: dek.toString('base64'),
                ciphertext: `vault:v${entry.version}:${wrapped}`,
                key_version: entry.version,
              },
            })
          )
          return
        }

        const decryptMatch = /^\/v1\/transit\/decrypt\/([^/]+)$/.exec(url)
        if (req.method === 'POST' && decryptMatch) {
          const entry = keys[decodeURIComponent(decryptMatch[1])]
          const rawCt = String(body.ciphertext ?? '')
          const m = /^vault:v(\d+):(.+)$/.exec(rawCt)
          if (!m) {
            res.writeHead(400)
            res.end()
            return
          }
          const ver = Number.parseInt(m[1], 10)
          const master = entry.secrets.get(ver)!
          const raw = Buffer.from(m[2], 'base64')
          const iv = raw.subarray(0, 12)
          const tag = raw.subarray(12, 28)
          const ct = raw.subarray(28)
          const decipher = createDecipheriv('aes-256-gcm', master, iv)
          decipher.setAAD(Buffer.from(String(body.context ?? ''), 'utf8'))
          decipher.setAuthTag(tag)
          const dek = Buffer.concat([decipher.update(ct), decipher.final()])
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: { plaintext: dek.toString('base64') } }))
          return
        }

        res.writeHead(404)
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const k8sJwtFile = join(tmpdir(), `k8s-sa-jwt-${Date.now()}`)
    await writeFile(k8sJwtFile, 'k8s-projected-jwt-token', 'utf8')

    try {
      // Produção rejeita HTTP não-loopback sem allowInsecureHttp
      assert.throws(
        () =>
          new VaultTransitKmsAdapter({
            address: 'http://openbao.prod.internal:8200',
            nodeEnv: 'production',
            auth: { mode: 'token', token: 'hvs.test' },
            financialKeyName: 'missionapp-financial',
            piiKeyName: 'missionapp-pii',
          }),
        /HTTPS em produção/
      )

      // 1. AppRole auth + derived financial key + non-derived PII key + retry em 429
      const vault = new VaultTransitKmsAdapter({
        address: `http://127.0.0.1:${address.port}`,
        auth: { mode: 'approle', roleId: 'my-role', secretId: 'my-secret' },
        financialKeyName: 'missionapp-financial',
        piiKeyName: 'missionapp-pii',
        retryBaseDelayMs: 5,
      })

      await vault.healthCheck()
      assert.equal(appRoleLogins, 1)

      const cipher = new KmsEnvelopeCipher(vault)
      // `vault:v1:...` contém `:` dentro do wrappedDek e funciona normalmente no formato `kms:v1:...`
      const finTokenV1 = await cipher.seal(
        'financial',
        'financial_config',
        'm-1',
        'pixKey',
        'pix@openbao.org'
      )
      assert.isTrue(KmsEnvelopeCipher.isStrictKmsToken(finTokenV1))
      assert.include(finTokenV1, 'vault:v1:')
      assert.isFalse(cipher.needsReencryption('financial', finTokenV1))
      assert.equal(
        await cipher.open('financial', 'financial_config', 'm-1', 'pixKey', finTokenV1),
        'pix@openbao.org'
      )

      // 2. Expiração/revogação (403) dispara re-login AppRole automático sem falha
      forceExpireTokenOnce = true
      const piiToken = await cipher.seal('pii', 'user', 'u-1', 'email', 'campo@openbao.org')
      assert.equal(appRoleLogins, 2)
      assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', piiToken), 'campo@openbao.org')

      // 3. Rotação da chave no OpenBao (v1 -> v2) detectada no healthCheck + reencrypt
      keys['missionapp-financial'].version = 2
      keys['missionapp-financial'].secrets.set(2, randomBytes(32))
      await vault.healthCheck()
      assert.isTrue(cipher.needsReencryption('financial', finTokenV1))

      const finTokenV2 = await cipher.reencrypt(
        'financial',
        'financial_config',
        'm-1',
        'pixKey',
        finTokenV1
      )
      assert.include(finTokenV2, 'vault:v2:')
      assert.isFalse(cipher.needsReencryption('financial', finTokenV2))
      assert.equal(
        await cipher.open('financial', 'financial_config', 'm-1', 'pixKey', finTokenV2),
        'pix@openbao.org'
      )

      vault.close()

      // 4. Kubernetes ServiceAccount JWT auth (pronto para VKS/K8s)
      const k8sVault = new VaultTransitKmsAdapter({
        address: `http://127.0.0.1:${address.port}`,
        auth: { mode: 'kubernetes', role: 'missionapp-api', jwtPath: k8sJwtFile },
        financialKeyName: 'missionapp-financial',
        piiKeyName: 'missionapp-pii',
        retryBaseDelayMs: 5,
      })
      await k8sVault.healthCheck()
      assert.equal(k8sLogins, 1)
      k8sVault.close()
    } finally {
      await unlink(k8sJwtFile).catch(() => {})
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('AwsKmsAdapter resolve alias para ARN canônico, assina STS sessionToken, faz retry em 429 e bloqueia cross-key swap', async ({
    assert,
  }) => {
    const finArn = 'arn:aws:kms:sa-east-1:000000000000:key/financial-key-v1'
    const piiArn = 'arn:aws:kms:sa-east-1:000000000000:key/pii-key-v1'
    const rogueArn = 'arn:aws:kms:sa-east-1:000000000000:key/attacker-key'
    const masterKey = randomBytes(32)
    let generateCalls = 0
    let decryptCalls = 0
    let lastAuthHeader = ''
    let lastSessionTokenHeader = ''
    let shouldFail = false
    let throttleOnce = true
    let returnRogueKeyOnDecrypt = false

    const server = createServer((req, res) => {
      const target = req.headers['x-amz-target']
      lastAuthHeader = String(req.headers.authorization ?? '')
      lastSessionTokenHeader = String(req.headers['x-amz-security-token'] ?? '')
      let rawBody = ''
      req.on('data', (chunk) => {
        rawBody += chunk
      })
      req.on('end', () => {
        if (shouldFail) {
          res.writeHead(503, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(JSON.stringify({ __type: 'KMSInternalException', message: 'KMS outage' }))
          return
        }

        const body = JSON.parse(rawBody || '{}') as {
          KeyId?: string
          CiphertextBlob?: string
          EncryptionContext?: Record<string, string>
        }

        if (target === 'TrentService.GenerateDataKey') {
          if (throttleOnce) {
            throttleOnce = false
            res.writeHead(429, { 'content-type': 'application/x-amz-json-1.1' })
            res.end(JSON.stringify({ __type: 'ThrottlingException' }))
            return
          }
          generateCalls += 1
          const dek = randomBytes(32)
          const iv = randomBytes(12)
          const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
          cipher.setAAD(Buffer.from(JSON.stringify(body.EncryptionContext ?? {})))
          const ct = Buffer.concat([cipher.update(dek), cipher.final()])
          const tag = cipher.getAuthTag()
          const blob = Buffer.concat([iv, tag, ct]).toString('base64')
          const resolvedArn =
            body.KeyId === 'alias/missionapp-financial' || body.KeyId === finArn ? finArn : piiArn

          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(
            JSON.stringify({
              KeyId: resolvedArn,
              Plaintext: dek.toString('base64'),
              CiphertextBlob: blob,
            })
          )
          return
        }

        if (target === 'TrentService.Decrypt') {
          decryptCalls += 1
          const raw = Buffer.from(body.CiphertextBlob!, 'base64')
          const iv = raw.subarray(0, 12)
          const tag = raw.subarray(12, 28)
          const ct = raw.subarray(28)
          const decipher = createDecipheriv('aes-256-gcm', masterKey, iv)
          decipher.setAAD(Buffer.from(JSON.stringify(body.EncryptionContext ?? {})))
          decipher.setAuthTag(tag)
          const dek = Buffer.concat([decipher.update(ct), decipher.final()])

          const returnedArn = returnRogueKeyOnDecrypt
            ? rogueArn
            : body.EncryptionContext?.domain === 'financial'
              ? finArn
              : piiArn

          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(
            JSON.stringify({
              KeyId: returnedArn,
              Plaintext: dek.toString('base64'),
            })
          )
          return
        }

        if (target === 'TrentService.DescribeKey') {
          const resolvedArn = body.KeyId === 'alias/missionapp-financial' ? finArn : piiArn
          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(
            JSON.stringify({
              KeyMetadata: { KeyId: resolvedArn, Arn: resolvedArn, KeyState: 'Enabled' },
            })
          )
          return
        }

        res.writeHead(400)
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }

    try {
      // Configurado com aliases — DescribeKey resolve para ARN canônico
      const awsKms = new AwsKmsAdapter({
        region: 'sa-east-1',
        endpoint: `http://127.0.0.1:${address.port}`,
        accessKeyId: 'ASIAEXAMPLE123456',
        secretAccessKey: 'super-secret-aws-key-example',
        sessionToken: 'FwoGZXIvYXdzEBYaD-sts-session-token',
        financialKeyId: 'alias/missionapp-financial',
        piiKeyId: 'alias/missionapp-pii',
        retryBaseDelayMs: 5,
      })

      await awsKms.healthCheck()
      assert.include(lastAuthHeader, 'AWS4-HMAC-SHA256')
      assert.include(lastAuthHeader, 'x-amz-security-token')
      assert.equal(lastSessionTokenHeader, 'FwoGZXIvYXdzEBYaD-sts-session-token')

      const cipher = new KmsEnvelopeCipher(awsKms)
      // Primeira tentativa toma 429 e recupera via retry exponencial
      const token = await cipher.seal('pii', 'user', 'u-1', 'email', 'sigiloso@campo.org')
      assert.equal(generateCalls, 1)

      // Alias resolvido para ARN canônico -> needsReencryption é false (corrige loop infinito de rotação!)
      assert.isFalse(cipher.needsReencryption('pii', token))

      // Primeira abertura chama Decrypt; segunda reutiliza cache TTL do DEK
      assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', token), 'sigiloso@campo.org')
      assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', token), 'sigiloso@campo.org')
      assert.equal(decryptCalls, 1)

      // Cross-key swap (Decrypt devolvendo KeyId não autorizado na mesma conta AWS) falha fechado
      const token2 = await cipher.seal('pii', 'user', 'u-2', 'email', 'segundo@campo.org')
      returnRogueKeyOnDecrypt = true
      await assert.rejects(
        () => cipher.open('pii', 'user', 'u-2', 'email', token2),
        /KeyId não autorizado/
      )
      returnRogueKeyOnDecrypt = false

      // Queda persistente do KMS falha fechado após retries
      shouldFail = true
      await assert.rejects(
        () => cipher.seal('pii', 'user', 'u-3', 'email', 'outro@campo.org'),
        /AWS KMS/
      )

      awsKms.close()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('CachingKeyManagementProvider limita RPCs de escrita por DEK, gera IV único por campo e invalida em rotação', async ({
    assert,
  }) => {
    let generateCalls = 0
    let currentKid = '11111111'
    const underlying = new LocalEnvKmsAdapter({
      financial: { activeKey: KEK_V1, previousKeys: [] },
      pii: { activeKey: PII_V1, previousKeys: [] },
    })

    const spyKms = {
      driver: underlying.driver,
      activeKeyId: () => currentKid,
      generateDataKey: async (domain: 'financial' | 'pii') => {
        generateCalls += 1
        const res = await underlying.generateDataKey(domain)
        return { ...res, keyId: currentKid }
      },
      decryptDataKey: async (domain: 'financial' | 'pii', edk: string) => {
        const res = await underlying.decryptDataKey(domain, edk)
        return { ...res, keyId: currentKid }
      },
      healthCheck: () => underlying.healthCheck(),
      close: () => underlying.close(),
    }

    const cached = new CachingKeyManagementProvider(spyKms, {
      writeTtlMs: 60_000,
      maxEncryptionsPerDek: 3,
    })
    const cipher = new KmsEnvelopeCipher(cached)

    // 3 selagens compartilham 1 única chamada generateDataKey, mas com IVs/ciphertexts distintos
    const t1 = await cipher.seal('pii', 'user', 'u-1', 'email', 'mesmo@campo.org')
    const t2 = await cipher.seal('pii', 'user', 'u-1', 'email', 'mesmo@campo.org')
    const t3 = await cipher.seal('pii', 'user', 'u-1', 'phoneNumber', '+5511999990000')
    assert.equal(generateCalls, 1)
    assert.notEqual(t1, t2)

    // A 4ª selagem excede maxEncryptionsPerDek=3 e gera nova DEK
    const t4 = await cipher.seal('pii', 'user', 'u-1', 'birthDate', '1990-01-01')
    assert.equal(generateCalls, 2)

    // Todas decifram perfeitamente (inclusive prova que zerar `plaintextKey.fill(0)` no caller não corrompeu o cache!)
    assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', t1), 'mesmo@campo.org')
    assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', t2), 'mesmo@campo.org')
    assert.equal(await cipher.open('pii', 'user', 'u-1', 'phoneNumber', t3), '+5511999990000')
    assert.equal(await cipher.open('pii', 'user', 'u-1', 'birthDate', t4), '1990-01-01')

    // Rotação de activeKeyId invalida imediatamente o cache de escrita
    currentKid = '22222222'
    const t5 = await cipher.seal('pii', 'user', 'u-2', 'email', 'rotacionado@campo.org')
    assert.equal(generateCalls, 3)
    assert.include(t5, 'kms:v1:22222222:')

    cached.close()
  })
})
