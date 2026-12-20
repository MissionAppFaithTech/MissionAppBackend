import { BlindIndex } from '#services/shared/crypto/blind_index'
import { ReencryptSensitiveDataService } from '#services/shared/crypto/reencrypt_sensitive_data_service'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import encryption from '@adonisjs/core/services/encryption'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose'
import type { JWK } from 'jose'
import { createHash } from 'node:crypto'

type EnvelopeKeyBody = {
  data: {
    envelopeKey: {
      kid: string
      alg: string
      enc: string
      jwk: JWK
      spkiSha256: string
    }
  }
}

async function sealForBackend(
  pub: EnvelopeKeyBody['data']['envelopeKey'],
  purpose: string,
  data: Record<string, unknown>
): Promise<string> {
  const key = await importJWK(pub.jwk, 'RSA-OAEP-256')
  const now = Math.floor(Date.now() / 1000)
  return new CompactEncrypt(
    new TextEncoder().encode(JSON.stringify({ purpose, iat: now, exp: now + 300, data }))
  )
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: pub.kid })
    .encrypt(key)
}

test.group(
  'Security - criptografia PII em repouso, blind indexes e envelope anti-MITM/BFF',
  (group) => {
    group.each.setup(async () => {
      const rollback = await testUtils.db().wrapInGlobalTransaction()
      return rollback
    })

    test('armazena email, phone_number, identity_document, zip e district cifrados no Postgres com blind indexes', async ({
      client,
      assert,
    }) => {
      const { user, missionary, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      // Atualiza identidade e endereço de atuação
      const idRes = await client
        .patch(router.builder().make('v1.missionary.identity.update')!)
        .bearerToken(token)
        .json({ identityType: 'CPF', identityDocument: '52998224725' })
      idRes.assertStatus(200)

      const addrRes = await client
        .patch(router.builder().make('v1.missionary.work_address.update')!)
        .bearerToken(token)
        .json({
          zip: '01310-100',
          district: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          country: 'Brasil',
        })
      addrRes.assertStatus(200)

      // Inspeciona linhas brutas no PostgreSQL: zero texto plano
      const rawUser = await db.from('users').where('id', user.id).firstOrFail()
      assert.match(rawUser.email, /^kms:v1:[0-9a-f]{8}:/)
      assert.notInclude(rawUser.email, user.email)
      assert.equal(rawUser.email_hash, new BlindIndex().email(user.email))
      assert.match(rawUser.phone_number, /^kms:v1:[0-9a-f]{8}:/)
      assert.notInclude(rawUser.phone_number, user.phoneNumber)

      const rawMissionary = await db.from('missionaries').where('id', missionary.id).firstOrFail()
      assert.match(rawMissionary.identity_document, /^kms:v1:[0-9a-f]{8}:/)
      assert.notInclude(rawMissionary.identity_document, '52998224725')
      assert.equal(
        rawMissionary.identity_document_hash,
        new BlindIndex().identityDocument('CPF', '52998224725')
      )

      const rawAddress = await db
        .from('missionary_work_addresses')
        .where('missionary_id', missionary.id)
        .firstOrFail()
      assert.match(rawAddress.zip, /^kms:v1:[0-9a-f]{8}:/)
      assert.notInclude(rawAddress.zip, '01310-100')
      assert.match(rawAddress.district, /^kms:v1:[0-9a-f]{8}:/)
      assert.notInclude(rawAddress.district, 'Bela Vista')
      // Cidade, estado e país permanecem em claro (públicos)
      assert.equal(rawAddress.city, 'São Paulo')
    })

    test('envelope ponta-a-ponta (Browser → BFF opaco → Backend) funciona na escrita e na leitura efêmera', async ({
      client,
      assert,
    }) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      // 1. Obtém chave pública do backend e verifica fingerprint SPKI (anti-MITM)
      const keyRes = await client.get(router.builder().make('v1.security.envelope_key.show')!)
      keyRes.assertStatus(200)
      const envelopeKey = (keyRes.body() as EnvelopeKeyBody).data.envelopeKey
      const importedSubtle = await crypto.subtle.importKey(
        'jwk',
        envelopeKey.jwk,
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        true,
        ['encrypt']
      )
      const spki = await crypto.subtle.exportKey('spki', importedSubtle)
      assert.equal(
        createHash('sha256').update(Buffer.from(spki)).digest('hex'),
        envelopeKey.spkiSha256
      )

      // 2. Escrita de identidade via envelope JWE opaco (BFF nunca vê o CPF)
      const identityEnvelope = await sealForBackend(envelopeKey, 'missionary.identity.update', {
        identityType: 'CPF',
        identityDocument: '11144477735',
      })
      const identityUpdate = await client
        .patch(router.builder().make('v1.missionary.identity.update')!)
        .bearerToken(token)
        .json({ encryptedEnvelope: identityEnvelope })
      identityUpdate.assertStatus(200)

      // 3. Escrita de endereço de atuação com zip/district selados no envelope
      const addrEnvelope = await sealForBackend(envelopeKey, 'missionary.work_address.update', {
        zip: '20040-020',
        district: 'Centro',
      })
      const addrUpdate = await client
        .patch(router.builder().make('v1.missionary.work_address.update')!)
        .bearerToken(token)
        .json({
          city: 'Rio de Janeiro',
          state: 'RJ',
          country: 'Brasil',
          encryptedEnvelope: addrEnvelope,
        })
      addrUpdate.assertStatus(200)

      // 4. Rejeita envelope de outro endpoint (purpose trocado)
      const wrongPurpose = await client
        .patch(router.builder().make('v1.missionary.identity.update')!)
        .bearerToken(token)
        .json({ encryptedEnvelope: addrEnvelope })
      wrongPurpose.assertStatus(422)
      wrongPurpose.assertBodyContains({ code: 'E_INVALID_ENCRYPTED_ENVELOPE' })

      // 5. Leitura de /account/profile com chave efêmera do browser: BFF só vê encryptedPii
      const ephemeral = await generateKeyPair('RSA-OAEP-256')
      const clientPublicJwk = await exportJWK(ephemeral.publicKey)
      const encodedClientKey = Buffer.from(JSON.stringify(clientPublicJwk), 'utf8').toString(
        'base64url'
      )

      const profileRes = await client
        .get(router.builder().make('v1.profile.show')!)
        .bearerToken(token)
        .header('x-client-encryption-key', encodedClientKey)
      profileRes.assertStatus(200)
      assert.include(profileRes.header('cache-control') ?? '', 'no-store')

      const body = profileRes.body() as {
        data: {
          user: { email: string | null; phoneNumber: string | null }
          missionary: { identityDocument: string | null }
          workAddress: { zip: string | null; district: string | null; city: string }
          encryptedPii: string
        }
      }
      // Campos confidenciais ocultos para o BFF
      assert.isNull(body.data.user.email)
      assert.isNull(body.data.user.phoneNumber)
      assert.isNull(body.data.missionary.identityDocument)
      assert.isNull(body.data.workAddress.zip)
      assert.isNull(body.data.workAddress.district)
      assert.equal(body.data.workAddress.city, 'Rio de Janeiro')
      assert.isString(body.data.encryptedPii)

      // Browser abre o JWE em memória com sua chave privada efêmera
      const { plaintext } = await compactDecrypt(body.data.encryptedPii, ephemeral.privateKey)
      const decrypted = JSON.parse(new TextDecoder().decode(plaintext)) as {
        purpose: string
        data: {
          email: string
          phoneNumber: string
          identityDocument: string | null
          zip: string | null
          district: string | null
        }
      }
      assert.equal(decrypted.purpose, 'account.profile.read')
      assert.equal(decrypted.data.email, user.email)
      assert.equal(decrypted.data.phoneNumber, user.phoneNumber)
      assert.equal(decrypted.data.identityDocument, '11144477735')
      assert.equal(decrypted.data.zip, '20040-020')
      assert.equal(decrypted.data.district, 'Centro')
    })

    test('ReencryptSensitiveDataService migra ciphertexts legados ADR-0043 para KMS envelope de forma idempotente', async ({
      assert,
    }) => {
      const { missionary } = await createActiveMissionary()
      const legacyPix = encryption
        .use('financial')
        .encrypt('legado@missao.org', { purpose: `financial_config:${missionary.id}:pixKey` })

      await db.table('financial_configs').insert({
        id: missionary.id,
        missionary_id: missionary.id,
        pix_key_type: 'EMAIL',
        pix_key: legacyPix,
        created_at: new Date(),
        updated_at: new Date(),
      })

      const dry = await new ReencryptSensitiveDataService().execute({
        domain: 'financial',
        dryRun: true,
      })
      assert.isAtLeast(dry.financialConfigs, 1)

      const migrated = await new ReencryptSensitiveDataService().execute({ domain: 'financial' })
      assert.isAtLeast(migrated.financialConfigs, 1)

      const raw = await db
        .from('financial_configs')
        .where('missionary_id', missionary.id)
        .firstOrFail()
      assert.match(raw.pix_key, /^kms:v1:[0-9a-f]{8}:/)

      // Segunda execução é idempotente (zero registros re-criptografados)
      const secondRun = await new ReencryptSensitiveDataService().execute({ domain: 'financial' })
      assert.equal(secondRun.financialConfigs, 0)
    })
  }
)
