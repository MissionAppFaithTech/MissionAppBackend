import { AwsKmsAdapter } from '#services/shared/crypto/kms/aws_kms_adapter'
import { KmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_envelope_cipher'
import { LocalEnvKmsAdapter } from '#services/shared/crypto/kms/local_env_kms_adapter'
import { test } from '@japa/runner'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const KEK_V1 = '1'.repeat(64)
const KEK_V2 = '2'.repeat(64)
const PII_V1 = '3'.repeat(64)
const PII_V2 = '4'.repeat(64)

test.group('KMS Envelope Encryption & Key Rotation', () => {
  test('LocalEnvKmsAdapter suporta envelope encryption, rotação sem downtime e aposentadoria da chave antiga', async ({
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

    // Troca de AAD (outro missionário ou outro campo) falha fechado
    await assert.rejects(() =>
      cipherV1.open('financial', 'financial_config', 'm-2', 'pixKey', tokenV1)
    )
    await assert.rejects(() =>
      cipherV1.open('financial', 'financial_config', 'm-1', 'agency', tokenV1)
    )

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

    // Registro migrado segue legível sem KEK_V1; registro não migrado falha fechado
    assert.equal(
      await cipherV2Only.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV2),
      'doacoes@missao.org'
    )
    await assert.rejects(() =>
      cipherV2Only.open('financial', 'financial_config', 'm-1', 'pixKey', tokenV1)
    )
  })

  test('AwsKmsAdapter assina requisições SigV4, usa EncryptionContext, cacheia DEK e falha fechado em erro', async ({
    assert,
  }) => {
    const masterKey = randomBytes(32)
    let generateCalls = 0
    let decryptCalls = 0
    let lastAuthHeader = ''
    let shouldFail = false

    const server = createServer((req, res) => {
      const target = req.headers['x-amz-target']
      lastAuthHeader = String(req.headers.authorization ?? '')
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
          generateCalls += 1
          const dek = randomBytes(32)
          const iv = randomBytes(12)
          const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
          cipher.setAAD(Buffer.from(JSON.stringify(body.EncryptionContext ?? {})))
          const ct = Buffer.concat([cipher.update(dek), cipher.final()])
          const tag = cipher.getAuthTag()
          const blob = Buffer.concat([iv, tag, ct]).toString('base64')

          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(
            JSON.stringify({
              KeyId: body.KeyId,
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

          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(
            JSON.stringify({
              KeyId: 'arn:aws:kms:sa-east-1:000000000000:key/financial-key-v1',
              Plaintext: dek.toString('base64'),
            })
          )
          return
        }

        if (target === 'TrentService.DescribeKey') {
          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' })
          res.end(JSON.stringify({ KeyMetadata: { KeyId: body.KeyId, KeyState: 'Enabled' } }))
          return
        }

        res.writeHead(400)
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }

    try {
      const awsKms = new AwsKmsAdapter({
        region: 'sa-east-1',
        endpoint: `http://127.0.0.1:${address.port}`,
        accessKeyId: 'AKIAEXAMPLE123456',
        secretAccessKey: 'super-secret-aws-key-example',
        financialKeyId: 'arn:aws:kms:sa-east-1:000000000000:key/financial-key-v1',
        piiKeyId: 'arn:aws:kms:sa-east-1:000000000000:key/pii-key-v1',
      })

      await awsKms.healthCheck()
      assert.include(lastAuthHeader, 'AWS4-HMAC-SHA256')

      const cipher = new KmsEnvelopeCipher(awsKms)
      const token = await cipher.seal('pii', 'user', 'u-1', 'email', 'sigiloso@campo.org')
      assert.equal(generateCalls, 1)

      // Primeira abertura chama Decrypt; segunda reutiliza cache TTL do DEK
      assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', token), 'sigiloso@campo.org')
      assert.equal(await cipher.open('pii', 'user', 'u-1', 'email', token), 'sigiloso@campo.org')
      assert.equal(decryptCalls, 1)

      // Queda do KMS falha fechado em novas chaves
      shouldFail = true
      await assert.rejects(
        () => cipher.seal('pii', 'user', 'u-2', 'email', 'outro@campo.org'),
        /AWS KMS/
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
