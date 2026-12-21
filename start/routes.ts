/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'
import { controllers } from '#generated/controllers'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'

const docsRoot = resolve(process.cwd(), 'docs', 'api', 'v1')

const docsContentTypes: Record<string, string> = {
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

router.get('/docs', async ({ response }) => {
  return response.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MissionApp API Docs</title>
  </head>
  <body>
    <script
      id="api-reference"
      data-url="/docs/api/v1/openapi.bundle.yaml"
    ></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </body>
</html>`)
})

router.get('/docs/api/v1/*', async ({ request, response }) => {
  const wildcard = request.param('*')
  const requestedPath = Array.isArray(wildcard) ? wildcard.join('/') : `${wildcard ?? ''}`
  const filePath = resolve(docsRoot, requestedPath)

  if (!filePath.startsWith(docsRoot)) {
    return response.badRequest({ message: 'Caminho inválido' })
  }

  try {
    const content = await readFile(filePath, 'utf8')
    const contentType = docsContentTypes[extname(filePath)] ?? 'text/plain; charset=utf-8'

    return response.type(contentType).send(content)
  } catch {
    return response.notFound({ message: 'Arquivo de documentação não encontrado' })
  }
})

router.get('/', () => {
  return { hello: 'world' }
})

router.get('/health/live', [controllers.Health, 'live']).as('health.live')
router.get('/health/ready', [controllers.Health, 'ready']).as('health.ready')

router
  .group(() => {
    router
      .get('security/envelope-key', [controllers.security.EnvelopeKeys, 'show'])
      .use(middleware.envelopeKeyRateLimit())
      .as('security.envelope_key.show')

    router.post('accounts', [controllers.user.Account, 'store']).use(
      middleware.unsealPiiEnvelope({
        purpose: 'account.signup',
        confidentialFields: ['email', 'phoneNumber', 'password', 'passwordConfirmation'],
      })
    )
    // NOTE: público porque o candidato ainda não tem conta; cria a agência e a
    // comunidade de fé novas no mesmo cadastro, daí o rate limit por IP
    router
      .post('accounts/missionaries', [controllers.user.MissionaryAccounts, 'store'])
      .use(middleware.signupRateLimit())
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.missionary_signup',
          confidentialFields: [
            'email',
            'phoneNumber',
            'password',
            'passwordConfirmation',
            'identityDocument',
            'birthDate',
          ],
        })
      )
    router
      .get('accounts/username-availability', [controllers.user.UsernameAvailability, 'show'])
      .use(middleware.usernameAvailabilityRateLimit())
    router
      .group(() => {
        router.post('media-assets', [controllers.mediaAsset.MediaAssets, 'store'])
        router.get('media-assets/:id', [controllers.mediaAsset.MediaAssets, 'show'])

        // Upload direto ao storage: reserva + URL pré-assinada, depois confirmação
        // (ação com regra própria — dispara validação e compressão no worker)
        router.post('media-assets/uploads', [controllers.mediaAsset.MediaUploads, 'store'])
        router.post('media-assets/:id/completion', [
          controllers.mediaAsset.MediaUploadCompletions,
          'store',
        ])
      })
      .use(middleware.auth())

    // NOTE: listagem e detalhe são públicos (RF 9.3): o visitante anônimo vê o
    // projeto no perfil do missionário, com o mesmo orçamento de rate limit e o
    // mesmo cache HTTP do perfil público, de onde é aberto (ADR-0045). Escrita
    // continua exigindo auth.
    router
      .resource('impact-projects', controllers.impactProject.ImpactProjects)
      .apiOnly()
      .use(['index', 'show'], middleware.publicProfileRateLimit())
      .use(['store', 'update', 'destroy'], middleware.auth())

    // NOTE: listagem e detalhe de postagens também são públicos (RF 1.4 /
    // RF 24.3): o visitante lê o perfil do missionário; curtir, comentar e
    // escrever continuam exigindo auth.
    router
      .resource('posts', controllers.post.Posts)
      .apiOnly()
      .use(['index', 'show'], middleware.publicProfileRateLimit())
      .use(['store', 'update', 'destroy'], middleware.auth())

    // Feed cronológico (RF 4.4.2, RF 5.3): seguidos e, para o missionário, as próprias
    router.get('feed', [controllers.post.Feeds, 'index']).use(middleware.auth())

    router
      .resource('missionary-agencies', controllers.missionary.MissionaryAgencies)
      .apiOnly()
      .use(['index', 'show'], middleware.publicCatalogRateLimit({ catalog: 'missionary_agencies' }))
      .use(['store', 'update', 'destroy'], middleware.auth())

    router
      .resource('faith-communities', controllers.missionary.FaithCommunities)
      .apiOnly()
      .use(['index', 'show'], middleware.publicCatalogRateLimit({ catalog: 'faith_communities' }))
      .use(['store', 'update', 'destroy'], middleware.auth())

    // NOTE: perfil público de missionário — anônimo e só leitura (RF 1.4). O rate
    // limit tem orçamento separado para o servidor do Next que renderiza a página
    // pública com cache (ADR-0036).
    router
      .get('public/missionaries/:username', [controllers.missionary.PublicProfiles, 'show'])
      .use(middleware.publicProfileRateLimit())
      .as('public.missionaries.show')

    router
      .get('public/supporters/:username', [controllers.user.PublicSupporters, 'show'])
      .use(middleware.publicProfileRateLimit())
      .as('public.supporters.show')

    // NOTE: área de doação pública (RF 1.4, RF 12.2) — mesmo orçamento de rate
    // limit do perfil, de onde ela é aberta; o documento do titular sai mascarado
    router
      .get('public/missionaries/:username/donation', [
        controllers.financialConfig.PublicDonations,
        'show',
      ])
      .use(middleware.publicProfileRateLimit())
      .as('public.missionaries.donation')

    router
      .group(() => {
        router.post('login', [controllers.auth.AccessTokens, 'store']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'auth.login',
            confidentialFields: ['login', 'password'],
          })
        )
        router.delete('logout', [controllers.auth.AccessTokens, 'destroy'])
        router.post('refresh', [controllers.auth.RefreshTokens, 'store'])
        router.post('forgot-password', [controllers.auth.ForgotPassword, 'store']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'auth.forgot_password',
            confidentialFields: ['login'],
          })
        )
        router.patch('reset-password', [controllers.auth.ResetPassword, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'auth.reset_password',
            confidentialFields: ['token', 'newPassword', 'newPasswordConfirmation'],
          })
        )

        router
          .group(() => {
            router.get('sessions', [controllers.auth.Sessions, 'index'])
            router.delete('sessions', [controllers.auth.AllSessions, 'destroy'])
            router.delete('sessions/:familyId', [controllers.auth.Sessions, 'destroy'])
          })
          .use(middleware.auth())
      })
      .prefix('auth')
      .as('auth')

    router.get('account/profile', [controllers.user.Profile, 'show']).use(middleware.auth())
    router.patch('account/profile', [controllers.user.Profile, 'update']).use(middleware.auth())
    router
      .patch('account/email', [controllers.user.AccountEmail, 'update'])
      .use(middleware.auth())
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.email.update',
          confidentialFields: ['email', 'currentPassword'],
        })
      )
    // Encerramento de conta pelo titular (RF 15.5): missionário é desativado, apoiador excluído
    router
      .delete('account', [controllers.user.Account, 'destroy'])
      .use(middleware.auth())
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.close',
          confidentialFields: ['currentPassword'],
        })
      )
    router
      .patch('account/password', [controllers.user.AccountPassword, 'update'])
      .use(middleware.auth())
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.password.update',
          confidentialFields: ['currentPassword', 'newPassword', 'newPasswordConfirmation'],
        })
      )

    // Rede de conexões (RF 4.4.1, RF 5.2, RF 10.6, RF 11.6): seguir/desseguir
    // missionários públicos por UUID e listas restritas ao titular/ADMIN;
    // contadores atualizados via buffer no Dragonfly (ADR-0044)
    router
      .group(() => {
        router.get('users/:id/follow', [controllers.user.UserFollows, 'show'])
        router.get('users/:id/followers', [controllers.user.Followers, 'index'])
        router.get('users/:id/following', [controllers.user.Following, 'index'])

        router
          .group(() => {
            router.post('users/:id/follow', [controllers.user.UserFollows, 'store'])
            router.delete('users/:id/follow', [controllers.user.UserFollows, 'destroy'])
            router.post('posts/:id/like', [controllers.post.PostLikes, 'store'])
            router.delete('posts/:id/like', [controllers.post.PostLikes, 'destroy'])
          })
          .use(middleware.engagementRateLimit())
      })
      .use(middleware.auth())

    router
      .group(() => {
        router.patch('about', [controllers.missionary.About, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.about.update',
            confidentialFields: ['workAddress.zip', 'workAddress.district'],
          })
        )
        router.post('profile', [controllers.missionary.Profile, 'store'])
        router.patch('profile', [controllers.missionary.Profile, 'update'])
        router.patch('identity', [controllers.missionary.Identity, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.identity.update',
            confidentialFields: ['identityDocument'],
          })
        )
        router.patch('work-address', [controllers.missionary.WorkAddress, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.work_address.update',
            confidentialFields: ['zip', 'district'],
          })
        )
        router.get('donation-settings', [controllers.financialConfig.DonationSettings, 'show'])
        router
          .patch('donation-settings', [controllers.financialConfig.DonationSettings, 'update'])
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'missionary.donation_settings.update',
              confidentialFields: [
                'currentPassword',
                'pix.key',
                'bankTransfer.agency',
                'bankTransfer.accountNumber',
                'bankTransfer.holderName',
                'bankTransfer.holderDocument',
              ],
            })
          )
      })
      .prefix('missionaries')
      .as('missionary')
      .use(middleware.auth())

    router
      .group(() => {
        router.patch('about', [controllers.missionary.About, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.about.update',
            confidentialFields: ['workAddress.zip', 'workAddress.district'],
          })
        )
        router.patch('profile', [controllers.missionary.Profile, 'update'])
        router.patch('identity', [controllers.missionary.Identity, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.identity.update',
            confidentialFields: ['identityDocument'],
          })
        )
        router.patch('work-address', [controllers.missionary.WorkAddress, 'update']).use(
          middleware.unsealPiiEnvelope({
            purpose: 'missionary.work_address.update',
            confidentialFields: ['zip', 'district'],
          })
        )
        router.get('donation-settings', [controllers.financialConfig.DonationSettings, 'show'])
        router
          .patch('donation-settings', [controllers.financialConfig.DonationSettings, 'update'])
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'missionary.donation_settings.update',
              confidentialFields: [
                'currentPassword',
                'pix.key',
                'bankTransfer.agency',
                'bankTransfer.accountNumber',
                'bankTransfer.holderName',
                'bankTransfer.holderDocument',
              ],
            })
          )
      })
      .prefix('missionaries/:id')
      .as('missionary.admin')
      .use(middleware.auth())
  })
  .prefix('/api/v1')
  .as('v1')
