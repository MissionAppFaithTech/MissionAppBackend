import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MediaAssetStatus } from '#enums/media_asset/media_asset_status'
import MediaAsset from '#models/media_asset'
import { createTestUser } from '#tests/functional/auth/helpers'
import { assertNoStorageInternals } from '#tests/functional/media_asset/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import { test } from '@japa/runner'

type TokensBody = { data: { accessToken: string } }
type ApiBody = { data: Record<string, any> }

async function loginAndGetAccessToken(login: string, password: string, client: any) {
  const response = await client
    .post(router.builder().make('v1.auth.access_tokens.store')!)
    .json({ login, password })

  return (response.body() as TokensBody).data.accessToken as string
}

test.group('Media uploads', (group) => {
  group.each.setup(async () => {
    const rollback = await testUtils.db().wrapInGlobalTransaction()
    return rollback
  })

  test('reserva o asset e devolve URL pré-assinada com chave gerada pelo servidor', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const accessToken = await loginAndGetAccessToken(user.email, password, client)

    const response = await client
      .post(router.builder().make('v1.media_uploads.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        purpose: MediaAssetPurpose.POST_IMAGE,
        mimeType: 'image/jpeg',
        fileSizeBytes: 2048,
      })

    response.assertStatus(200)
    const { mediaAsset, upload } = (response.body() as ApiBody).data

    assert.equal(mediaAsset.status, MediaAssetStatus.PENDING_UPLOAD)
    assert.isNull(mediaAsset.url)
    // NOTE: a chave fica só no banco e na URL assinada; a resposta não expõe o storage
    assertNoStorageInternals(assert, mediaAsset)
    const reserved = await MediaAsset.findOrFail(mediaAsset.id)
    assert.match(reserved.fileKey, new RegExp(`^posts/images/${user.id}/.+\\.jpg$`))
    assert.equal(upload.method, 'PUT')
    assert.include(upload.url, reserved.fileKey)

    // NOTE: regressão de segurança — sem estes headers assinados o cliente
    // poderia enviar qualquer tipo/tamanho de arquivo para o bucket público
    const signedHeaders = new URL(upload.url).searchParams.get('X-Amz-SignedHeaders') ?? ''
    assert.includeMembers(signedHeaders.split(';'), ['content-type', 'content-length'])
    assert.equal(upload.headers['Content-Length'], '2048')
  })

  test('rejeita mime type não permitido para a finalidade', async ({ client }) => {
    const { user, password } = await createTestUser()
    const accessToken = await loginAndGetAccessToken(user.email, password, client)

    const response = await client
      .post(router.builder().make('v1.media_uploads.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        purpose: MediaAssetPurpose.IMPACT_PROJECT_COVER,
        mimeType: 'application/pdf',
        fileSizeBytes: 2048,
      })

    response.assertStatus(422)
  })

  test('rejeita arquivo acima do tamanho máximo', async ({ client }) => {
    const { user, password } = await createTestUser()
    const accessToken = await loginAndGetAccessToken(user.email, password, client)

    const response = await client
      .post(router.builder().make('v1.media_uploads.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({
        purpose: MediaAssetPurpose.POST_IMAGE,
        mimeType: 'image/png',
        fileSizeBytes: 50 * 1024 * 1024,
      })

    response.assertStatus(422)
  })

  test('confirma o upload só pelo autor; reconfirmar em processamento reenfileira', async ({
    client,
    assert,
  }) => {
    const { user, password } = await createTestUser()
    const accessToken = await loginAndGetAccessToken(user.email, password, client)

    const reserve = await client
      .post(router.builder().make('v1.media_uploads.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ purpose: MediaAssetPurpose.POST_IMAGE, mimeType: 'image/png', fileSizeBytes: 10 })

    const mediaAssetId = (reserve.body() as ApiBody).data.mediaAsset.id as string
    const completionUrl = router
      .builder()
      .params({ id: mediaAssetId })
      .make('v1.media_upload_completions.store')!

    const { user: intruder, password: intruderPassword } = await createTestUser()
    const intruderToken = await loginAndGetAccessToken(intruder.email, intruderPassword, client)

    const forbidden = await client
      .post(completionUrl)
      .header('Authorization', `Bearer ${intruderToken}`)
    forbidden.assertStatus(403)

    const completion = await client
      .post(completionUrl)
      .header('Authorization', `Bearer ${accessToken}`)
    completion.assertStatus(202)
    assertNoStorageInternals(assert, (completion.body() as ApiBody).data.mediaAsset)

    const asset = await MediaAsset.findOrFail(mediaAssetId)
    assert.equal(asset.status, MediaAssetStatus.PROCESSING)

    // NOTE: o job pode não ter sido enfileirado (falha depois do commit) —
    // confirmar de novo enquanto PROCESSING reenfileira em vez de travar
    const retried = await client
      .post(completionUrl)
      .header('Authorization', `Bearer ${accessToken}`)
    retried.assertStatus(202)

    asset.status = MediaAssetStatus.READY
    await asset.save()
    const afterReady = await client
      .post(completionUrl)
      .header('Authorization', `Bearer ${accessToken}`)
    afterReady.assertStatus(409)
    afterReady.assertBodyContains({ code: 'E_MEDIA_ASSET_INVALID_STATUS' })
  })

  test('detalha o asset apenas para o autor', async ({ client, assert }) => {
    const { user, password } = await createTestUser()
    const accessToken = await loginAndGetAccessToken(user.email, password, client)

    const reserve = await client
      .post(router.builder().make('v1.media_uploads.store')!)
      .header('Authorization', `Bearer ${accessToken}`)
      .json({ purpose: MediaAssetPurpose.POST_IMAGE, mimeType: 'image/png', fileSizeBytes: 10 })

    const showUrl = router
      .builder()
      .params({ id: (reserve.body() as ApiBody).data.mediaAsset.id })
      .make('v1.media_assets.show')!

    const own = await client.get(showUrl).header('Authorization', `Bearer ${accessToken}`)
    own.assertStatus(200)
    assertNoStorageInternals(assert, (own.body() as ApiBody).data.mediaAsset)

    const { user: other, password: otherPassword } = await createTestUser()
    const otherToken = await loginAndGetAccessToken(other.email, otherPassword, client)

    const foreign = await client.get(showUrl).header('Authorization', `Bearer ${otherToken}`)
    foreign.assertStatus(403)
  })
})
