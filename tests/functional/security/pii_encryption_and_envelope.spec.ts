import MissionaryAgency from '#models/missionary_agency'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { ReencryptSensitiveDataService } from '#services/shared/crypto/reencrypt_sensitive_data_service'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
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

    test('fail-closed para x-client-type: web rejeita campos sigilosos fora de encryptedEnvelope', async ({
      client,
      assert,
    }) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      // Cadastro em plaintext vindo do BFF web -> 422
      const signupRes = await client
        .post(router.builder().make('v1.account.store')!)
        .header('x-client-type', 'web')
        .json({
          fullName: 'Apoiador Vazado',
          username: `leak_${Date.now().toString(36)}`,
          gender: 'MALE',
          email: 'leak@missionapp.test',
          phoneNumber: '+5511988887777',
          password: 'Password@123',
          passwordConfirmation: 'Password@123',
        })
      signupRes.assertStatus(422)
      assert.equal(
        (signupRes.body() as unknown as { code: string }).code,
        'E_INVALID_ENCRYPTED_ENVELOPE'
      )

      // Login em plaintext vindo do BFF web -> 422
      const loginRes = await client
        .post(router.builder().make('v1.auth.access_tokens.store')!)
        .header('x-client-type', 'web')
        .json({ login: user.email, password })
      loginRes.assertStatus(422)
      assert.equal(
        (loginRes.body() as unknown as { code: string }).code,
        'E_INVALID_ENCRYPTED_ENVELOPE'
      )

      // About com workAddress.zip em plaintext vindo do BFF web -> 422
      const aboutRes = await client
        .patch(router.builder().make('v1.missionary.about.update')!)
        .header('x-client-type', 'web')
        .bearerToken(token)
        .json({
          workAddress: { city: 'Recife', state: 'PE', country: 'Brasil', zip: '50010000' },
        })
      aboutRes.assertStatus(422)
      assert.equal(
        (aboutRes.body() as unknown as { code: string }).code,
        'E_INVALID_ENCRYPTED_ENVELOPE'
      )

      // Doações com currentPassword/pix.key em plaintext vindo do BFF web -> 422
      const donationRes = await client
        .patch(router.builder().make('v1.missionary.donation_settings.update')!)
        .header('x-client-type', 'web')
        .bearerToken(token)
        .json({
          currentPassword: password,
          pix: { keyType: 'EMAIL', key: 'vazado@missao.org' },
        })
      donationRes.assertStatus(422)
      assert.equal(
        (donationRes.body() as unknown as { code: string }).code,
        'E_INVALID_ENCRYPTED_ENVELOPE'
      )
    })

    test('ciclo completo Zero-Trust BFF (x-client-type: web): cadastro missionário com birth_date cifrado, login JWE, about deep-merge, SSR redigido e doações seladas', async ({
      client,
      assert,
    }) => {
      const keyRes = await client.get('/api/v1/security/envelope-key')
      keyRes.assertStatus(200)
      const { kid, jwk } = (keyRes.body() as EnvelopeKeyBody).data.envelopeKey
      const publicKey = await importJWK(jwk, 'RSA-OAEP-256')

      const seal = async (purpose: string, data: Record<string, unknown>) =>
        new CompactEncrypt(
          new TextEncoder().encode(
            JSON.stringify({
              purpose,
              iat: Math.floor(Date.now() / 1000),
              exp: Math.floor(Date.now() / 1000) + 120,
              data,
            })
          )
        )
          .setProtectedHeader({
            alg: 'RSA-OAEP-256',
            enc: 'A256GCM',
            kid,
            typ: 'missionapp-pii+jwe',
          })
          .encrypt(publicKey)

      const agency = await MissionaryAgency.create({ name: `Agência ZT ${Date.now()}`, city: 'SP' })
      const email = `zt_${Date.now()}@missionapp.test`
      const username = `zt_${Date.now().toString(36)}`
      const password = 'Password@123'

      // 1. Cadastro missionário via BFF web: PII + birthDate + senha dentro do JWE
      const signupEnvelope = await seal('account.missionary_signup', {
        email,
        phoneNumber: '+5511977776666',
        password,
        passwordConfirmation: password,
        identityDocument: '52998224725',
        birthDate: '1991-08-22',
      })
      const signupRes = await client
        .post(router.builder().make('v1.missionary_accounts.store')!)
        .header('x-client-type', 'web')
        .header('x-forwarded-for', uniqueClientIp())
        .json({
          fullName: 'Missionário Zero Trust',
          username,
          gender: 'MALE',
          identityType: 'CPF',
          missionaryAgencyId: agency.id,
          encryptedEnvelope: signupEnvelope,
        })
      signupRes.assertStatus(200)
      const signupBody = signupRes.body() as unknown as {
        data: {
          accessToken: string
          user: {
            id: string
            username: string
            email: string | null
            phoneNumber: string | null
            birthDate: string | null
          }
          missionary: { identityDocument: string | null }
        }
      }
      // BFF web nunca recebe PII em texto claro na resposta
      assert.equal(signupBody.data.user.username, username)
      assert.isNull(signupBody.data.user.email)
      assert.isNull(signupBody.data.user.phoneNumber)
      assert.isNull(signupBody.data.user.birthDate)
      assert.isNull(signupBody.data.missionary.identityDocument)

      // birth_date cifrado em repouso no Postgres (kms:v1:...)
      const rawUser = await db.from('users').where('id', signupBody.data.user.id).firstOrFail()
      assert.match(rawUser.birth_date, /^kms:v1:[0-9a-f]{8}:/)
      assert.notEqual(rawUser.birth_date, '1991-08-22')

      // 2. Login via BFF web com JWE -> resposta também redigida
      const loginRes = await client
        .post(router.builder().make('v1.auth.access_tokens.store')!)
        .header('x-client-type', 'web')
        .json({ encryptedEnvelope: await seal('auth.login', { login: email, password }) })
      loginRes.assertStatus(200)
      const loginBody = loginRes.body() as unknown as {
        data: { accessToken: string; user: { email: string | null; phoneNumber: string | null } }
      }
      assert.isNull(loginBody.data.user.email)
      assert.isNull(loginBody.data.user.phoneNumber)
      const token = loginBody.data.accessToken

      // 3. PATCH /missionaries/about com deep merge (city/state/country fora + zip/district no JWE)
      const aboutRes = await client
        .patch(router.builder().make('v1.missionary.about.update')!)
        .header('x-client-type', 'web')
        .bearerToken(token)
        .json({
          workAddress: { city: 'Recife', state: 'PE', country: 'Brasil' },
          encryptedEnvelope: await seal('missionary.about.update', {
            workAddress: { zip: '50010-000', district: 'Santo Antônio' },
          }),
        })
      aboutRes.assertStatus(200)
      const aboutBody = aboutRes.body() as unknown as {
        data: { workAddress: { city: string; zip: string | null; district: string | null } }
      }
      assert.equal(aboutBody.data.workAddress.city, 'Recife')
      assert.isNull(aboutBody.data.workAddress.zip)
      assert.isNull(aboutBody.data.workAddress.district)

      // 4. GET /account/profile SSR (x-client-type: web sem chave efêmera) -> tudo redigido
      const ssrProfile = await client
        .get(router.builder().make('v1.profile.show')!)
        .header('x-client-type', 'web')
        .bearerToken(token)
      ssrProfile.assertStatus(200)
      const ssrBody = ssrProfile.body() as unknown as {
        data: {
          user: { email: string | null; phoneNumber: string | null; birthDate: string | null }
          workAddress: { city: string; zip: string | null; district: string | null }
          encryptedPii?: string
        }
      }
      assert.isNull(ssrBody.data.user.email)
      assert.isNull(ssrBody.data.user.phoneNumber)
      assert.isNull(ssrBody.data.user.birthDate)
      assert.equal(ssrBody.data.workAddress.city, 'Recife')
      assert.isNull(ssrBody.data.workAddress.zip)
      assert.isNull(ssrBody.data.workAddress.district)
      assert.isUndefined(ssrBody.data.encryptedPii)

      // 5. PATCH & GET /missionaries/donation-settings via BFF web com JWE + chave efêmera de leitura
      const ephemeral = await generateKeyPair('RSA-OAEP-256', { modulusLength: 2048 })
      const encodedClientKey = Buffer.from(
        JSON.stringify(await exportJWK(ephemeral.publicKey)),
        'utf8'
      ).toString('base64url')

      const saveDonationRes = await client
        .patch(router.builder().make('v1.missionary.donation_settings.update')!)
        .header('x-client-type', 'web')
        .header('x-client-encryption-key', encodedClientKey)
        .bearerToken(token)
        .json({
          donationMessage: 'Obrigado pela generosidade!',
          encryptedEnvelope: await seal('missionary.donation_settings.update', {
            currentPassword: password,
            pix: { keyType: 'EMAIL', key: 'ofertas@zt.org' },
            bankTransfer: {
              bankName: 'Banco do Brasil',
              bankNumber: '001',
              agency: '1234-5',
              accountNumber: '98765-4',
              accountType: 'CHECKING',
              holderName: 'Missionário Zero Trust',
              holderDocument: '52998224725',
            },
          }),
        })
      saveDonationRes.assertStatus(200)
      const donationBody = saveDonationRes.body() as unknown as {
        data: {
          donationSettings: {
            donationMessage: string
            pix: { status: string; keyType: string; key: string | null }
            bankTransfer: {
              status: string
              bankName: string
              agency: string | null
              accountNumber: string | null
              holderName: string | null
              holderDocument: string | null
            }
          }
          encryptedPii: string
        }
      }
      // Metadados públicos permanecem visíveis; dados privados ficam nulos fora do encryptedPii
      assert.equal(donationBody.data.donationSettings.pix.status, 'ACTIVE')
      assert.isNull(donationBody.data.donationSettings.pix.key)
      assert.isNull(donationBody.data.donationSettings.bankTransfer.holderDocument)
      assert.isString(donationBody.data.encryptedPii)

      const { plaintext: donationPlain } = await compactDecrypt(
        donationBody.data.encryptedPii,
        ephemeral.privateKey
      )
      const unsealedDonation = JSON.parse(new TextDecoder().decode(donationPlain)) as {
        purpose: string
        data: { pixKey: string; holderDocument: string; accountNumber: string }
      }
      assert.equal(unsealedDonation.purpose, 'missionary.donation_settings.read')
      assert.equal(unsealedDonation.data.pixKey, 'ofertas@zt.org')
      assert.equal(unsealedDonation.data.holderDocument, '52998224725')
      assert.equal(unsealedDonation.data.accountNumber, '98765-4')
    })
  }
)
