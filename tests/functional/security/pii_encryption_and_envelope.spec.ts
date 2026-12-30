import { DEFAULT_BROWSER_KEY } from '#tests/helpers/browser_helper'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import AuthSession from '#models/auth_session'
import Missionary from '#models/missionary'
import { MembershipStatus } from '#enums/user/membership_status'
import MissionaryAgency from '#models/missionary_agency'
import User from '#models/user'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { ReencryptSensitiveDataService } from '#services/shared/crypto/reencrypt_sensitive_data_service'
import env from '#start/env'
import { createActiveMissionary } from '#tests/functional/follower/helpers'
import { loginAs } from '#tests/functional/media_asset/helpers'
import { uniqueClientIp } from '#tests/functional/missionary/helpers'
import { BFF_SECRET_HEADER } from '#utils/client_ip'
import encryption from '@adonisjs/core/services/encryption'
import router from '@adonisjs/core/services/router'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose'
import type { JWK } from 'jose'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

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
  data: Record<string, unknown>,
  boundTo?: string
): Promise<string> {
  const key = await importJWK(pub.jwk, 'RSA-OAEP-256')
  const now = Math.floor(Date.now() / 1000)
  return new CompactEncrypt(
    new TextEncoder().encode(
      JSON.stringify({ purpose, jti: randomUUID(), iat: now, exp: now + 300, boundTo, data })
    )
  )
    .setProtectedHeader({
      alg: 'RSA-OAEP-256',
      enc: 'A256GCM',
      kid: pub.kid,
      typ: 'missionapp-pii+jwe',
    })
    .encrypt(key)
}

test.group(
  'Security - criptografia PII em repouso, blind indexes, anti-replay, anti-downgrade e KMS',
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
      assert.equal(rawAddress.city, 'São Paulo')
    })

    test('ataque de prefix-spoofing (kms:v1:...) é cifrado normalmente sem DoS e falha de save() preserva texto plano em memória', async ({
      client,
      assert,
    }) => {
      const { user, missionary, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)
      const spoofedDistrict = 'kms:v1:deadbeef:fake-payload'

      const addrRes = await client
        .patch(router.builder().make('v1.missionary.work_address.update')!)
        .bearerToken(token)
        .json({
          zip: '01310-100',
          district: spoofedDistrict,
          city: 'São Paulo',
          state: 'SP',
          country: 'Brasil',
        })
      addrRes.assertStatus(200)

      // Banco armazena o texto spoofado cifrado (não literal)
      const rawAddress = await db
        .from('missionary_work_addresses')
        .where('missionary_id', missionary.id)
        .firstOrFail()
      assert.notEqual(rawAddress.district, spoofedDistrict)
      assert.match(rawAddress.district, /^kms:v1:[0-9a-f]{8}:/)

      // Leitura subsequente não sofre DoS e devolve o texto exato
      const profileRes = await client
        .get(router.builder().make('v1.profile.show')!)
        .bearerToken(token)
      profileRes.assertStatus(200)
      const profileBody = profileRes.body() as { data: { workAddress: { district: string } } }
      assert.equal(profileBody.data.workAddress.district, spoofedDistrict)

      // Falha em save() (ex.: violação UNIQUE em email_hash) restaura texto plano na instância
      const { user: other } = await createActiveMissionary()
      const reloaded = await User.findOrFail(user.id)
      reloaded.email = other.email
      await assert.rejects(() => reloaded.save())
      assert.equal(reloaded.email, other.email)
      assert.notMatch(reloaded.email, /^kms:v1:/)
    })

    test('envelope ponta-a-ponta (Browser → BFF opaco → Backend): escrita, uso único no PostgreSQL e leitura efêmera', async ({
      client,
      assert,
    }) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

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

      // 1. Escrita de identidade via envelope JWE opaco (1ª tentativa -> 200)
      const { contextId } = await AuthSession.findByOrFail('userId', user.id)
      const identityEnvelope = await sealForBackend(
        envelopeKey,
        'missionary.identity.update',
        { identityType: 'CPF', identityDocument: '11144477735' },
        contextId
      )
      const identityUpdate = await client
        .patch(router.builder().make('v1.missionary.identity.update')!)
        .bearerToken(token)
        .json({ encryptedEnvelope: identityEnvelope })
      identityUpdate.assertStatus(200)

      // 2. Replay HTTP do mesmo envelope JWE -> 422 E_INVALID_ENCRYPTED_ENVELOPE (uso único)
      const replayedUpdate = await client
        .patch(router.builder().make('v1.missionary.identity.update')!)
        .bearerToken(token)
        .json({ encryptedEnvelope: identityEnvelope })
      replayedUpdate.assertStatus(422)
      replayedUpdate.assertBodyContains({ code: 'E_INVALID_ENCRYPTED_ENVELOPE' })

      // 3. Escrita de endereço de atuação com zip/district selados no envelope
      const addrEnvelope = await sealForBackend(
        envelopeKey,
        'missionary.work_address.update',
        {
          zip: '20040-020',
          district: 'Centro',
        },
        contextId
      )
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

      // 5. Leitura de /account/profile com chave efêmera do browser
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
      assert.isNull(body.data.user.email)
      assert.isNull(body.data.user.phoneNumber)
      assert.isNull(body.data.missionary.identityDocument)
      assert.isNull(body.data.workAddress.zip)
      assert.isNull(body.data.workAddress.district)
      assert.equal(body.data.workAddress.city, 'Rio de Janeiro')
      assert.isString(body.data.encryptedPii)

      const { plaintext } = await compactDecrypt(body.data.encryptedPii, ephemeral.privateKey)
      const decrypted = JSON.parse(new TextDecoder().decode(plaintext)) as {
        purpose: string
        jti: string
        data: {
          email: string
          phoneNumber: string
          identityDocument: string | null
          zip: string | null
          district: string | null
        }
      }
      assert.equal(decrypted.purpose, 'account.profile.read')
      assert.isString(decrypted.jti)
      assert.equal(decrypted.data.email, user.email)
      assert.equal(decrypted.data.phoneNumber, user.phoneNumber)
      assert.equal(decrypted.data.identityDocument, '11144477735')
      assert.equal(decrypted.data.zip, '20040-020')
      assert.equal(decrypted.data.district, 'Centro')
    })

    test('proteção anti-downgrade: BFF autenticado com BFF_SHARED_SECRET não pode omitir x-client-type: web para obter texto plano', async ({
      client,
      assert,
      cleanup,
    }) => {
      const previousSecret = env.get('BFF_SHARED_SECRET')
      const bffSecret = randomBytes(32).toString('hex')
      env.set('BFF_SHARED_SECRET', bffSecret)
      cleanup(() => {
        env.set('BFF_SHARED_SECRET', previousSecret ?? '')
      })

      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

      // 1. Escrita em plaintext SEM `x-client-type: web`, mas COM `x-missionapp-bff-secret` -> 422 fail-closed
      const loginDowngrade = await client
        .post(router.builder().make('v1.auth.access_tokens.store')!)
        .header(BFF_SECRET_HEADER, bffSecret)
        .json({ login: user.email, password })
      loginDowngrade.assertStatus(422)
      loginDowngrade.assertBodyContains({ code: 'E_INVALID_ENCRYPTED_ENVELOPE' })

      // 2. Leitura SEM `x-client-type: web`, mas COM `x-missionapp-bff-secret` -> PII continua redigida!
      const readDowngrade = await client
        .get(router.builder().make('v1.profile.show')!)
        .header(BFF_SECRET_HEADER, bffSecret)
        .bearerToken(token)
      readDowngrade.assertStatus(200)
      assert.include(readDowngrade.header('cache-control') ?? '', 'no-store')
      const body = readDowngrade.body() as {
        data: {
          user: { email: string | null; phoneNumber: string | null; birthDate: string | null }
        }
      }
      assert.isNull(body.data.user.email)
      assert.isNull(body.data.user.phoneNumber)
      assert.isNull(body.data.user.birthDate)
    })

    test('ReencryptSensitiveDataService migra ciphertexts legados e recalcula blind indexes de forma segura e idempotente', async ({
      assert,
    }) => {
      const { user, missionary } = await createActiveMissionary()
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

      // Simula email_hash desatualizado de uma rotação de PII_BLIND_INDEX_KEY
      const staleHash = '0'.repeat(64)
      await db.from('users').where('id', user.id).update({ email_hash: staleHash })

      const dry = await new ReencryptSensitiveDataService().execute({
        domain: 'all',
        dryRun: true,
        rehashBlindIndexes: true,
      })
      assert.isAtLeast(dry.financialConfigs, 1)
      assert.isAtLeast(dry.blindIndexesRehashed, 1)

      const migrated = await new ReencryptSensitiveDataService().execute({
        domain: 'all',
        rehashBlindIndexes: true,
      })
      assert.isAtLeast(migrated.financialConfigs, 1)
      assert.isAtLeast(migrated.blindIndexesRehashed, 1)

      const rawFin = await db
        .from('financial_configs')
        .where('missionary_id', missionary.id)
        .firstOrFail()
      assert.match(rawFin.pix_key, /^kms:v1:[0-9a-f]{8}:/)

      const rawUser = await db.from('users').where('id', user.id).firstOrFail()
      assert.equal(rawUser.email_hash, new BlindIndex().email(user.email))

      // Segunda execução é idempotente
      const secondRun = await new ReencryptSensitiveDataService().execute({
        domain: 'all',
        rehashBlindIndexes: true,
      })
      assert.equal(secondRun.financialConfigs, 0)
      assert.equal(secondRun.blindIndexesRehashed, 0)
    })

    test('o aviso de redefinição nunca guarda email ou token em claro no banco', async ({
      client,
      assert,
    }) => {
      const { user } = await createActiveMissionary()

      const res = await client
        .post(router.builder().make('v1.auth.forgot_password.store')!)
        .json({ login: user.email })
      res.assertStatus(200)

      const row = await db.from('security_notifications').where('user_id', user.id).firstOrFail()
      assert.match(row.payload, /^kms:v1:/)
      const rawJson = JSON.stringify(row)
      assert.notInclude(rawJson, user.email)
      assert.notInclude(rawJson, 'token=')
    })

    test('probes /health/live e /health/ready confirmam Postgres, Dragonfly e KMS ativos', async ({
      client,
      assert,
    }) => {
      const live = await client.get(router.builder().make('health.live')!)
      live.assertStatus(200)
      assert.deepEqual(live.body(), { status: 'ok' })

      const ready = await client.get(router.builder().make('health.ready')!)
      ready.assertStatus(200)
      assert.deepEqual(ready.body(), {
        status: 'ok',
        functions: { publicPages: 'up', reading: 'up', signedOperations: 'up', signIn: 'up' },
        checks: { database: 'up', redis: 'up', kms: 'up', sessionWriter: 'up', recoveryKeys: 'up' },
      })
    })

    test('fail-closed para x-client-type: web rejeita campos sigilosos fora de encryptedEnvelope', async ({
      client,
      assert,
    }) => {
      const { user, password } = await createActiveMissionary()
      const token = await loginAs(client, user, password)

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

      const loginRes = await client
        .post(router.builder().make('v1.auth.access_tokens.store')!)
        .header('x-client-type', 'web')
        .json({ login: user.email, password })
      loginRes.assertStatus(422)
      assert.equal(
        (loginRes.body() as unknown as { code: string }).code,
        'E_INVALID_ENCRYPTED_ENVELOPE'
      )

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
      const envelopeKey = (keyRes.body() as EnvelopeKeyBody).data.envelopeKey

      const agency = await MissionaryAgency.create({ name: `Agência ZT ${Date.now()}`, city: 'SP' })
      const email = `zt_${Date.now()}@missionapp.test`
      const username = `zt_${Date.now().toString(36)}`
      const password = 'Password@123'

      const signupEnvelope = await sealForBackend(envelopeKey, 'account.missionary_signup', {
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
      signupRes.assertStatus(201)
      const signupBody = signupRes.body() as unknown as {
        data: {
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
      assert.equal(signupBody.data.user.username, username)
      assert.isNull(signupBody.data.user.email)
      assert.isNull(signupBody.data.user.phoneNumber)
      assert.isNull(signupBody.data.user.birthDate)
      assert.isNull(signupBody.data.missionary.identityDocument)

      const rawUser = await db.from('users').where('id', signupBody.data.user.id).firstOrFail()
      assert.match(rawUser.birth_date, /^kms:v1:[0-9a-f]{8}:/)
      assert.notEqual(rawUser.birth_date, '1991-08-22')

      await User.query()
        .where('id', signupBody.data.user.id)
        .update({ membershipStatus: MembershipStatus.ACTIVE })
      await Missionary.query()
        .where('userId', signupBody.data.user.id)
        .update({ status: MissionaryStatus.APPROVED })
      const loginRes = await client
        .post(router.builder().make('v1.auth.access_tokens.store')!)
        .header('x-client-type', 'web')
        .json({
          encryptedEnvelope: await sealForBackend(
            envelopeKey,
            'auth.login',
            {
              login: email,
              password,
            },
            DEFAULT_BROWSER_KEY
          ),
        })
      loginRes.assertStatus(200)
      const loginBody = loginRes.body() as unknown as {
        data: {
          accessToken: string
          session: { contextId: string }
          user: { email: string | null; phoneNumber: string | null }
        }
      }
      assert.isNull(loginBody.data.user.email)
      assert.isNull(loginBody.data.user.phoneNumber)
      const token = loginBody.data.accessToken

      const aboutRes = await client
        .patch(router.builder().make('v1.missionary.about.update')!)
        .header('x-client-type', 'web')
        .bearerToken(token)
        .json({
          workAddress: { city: 'Recife', state: 'PE', country: 'Brasil' },
          encryptedEnvelope: await sealForBackend(
            envelopeKey,
            'missionary.about.update',
            { workAddress: { zip: '50010-000', district: 'Santo Antônio' } },
            loginBody.data.session.contextId
          ),
        })
      aboutRes.assertStatus(200)
      const aboutBody = aboutRes.body() as unknown as {
        data: { workAddress: { city: string; zip: string | null; district: string | null } }
      }
      assert.equal(aboutBody.data.workAddress.city, 'Recife')
      assert.isNull(aboutBody.data.workAddress.zip)
      assert.isNull(aboutBody.data.workAddress.district)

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
          encryptedEnvelope: await sealForBackend(
            envelopeKey,
            'missionary.donation_settings.update',
            {
              revision: 0,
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
            },
            loginBody.data.session.contextId
          ),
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
