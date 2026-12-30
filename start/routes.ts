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

router
  .get('/docs', async ({ response }) => {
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
  .use(middleware.access('public'))

router
  .get('/docs/api/v1/*', async ({ request, response }) => {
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
  .use(middleware.access('public'))

router
  .get('/', () => {
    return { hello: 'world' }
  })
  .use(middleware.access('public'))

router
  .get('/health/live', [controllers.Health, 'live'])
  .as('health.live')
  .use(middleware.access('public'))
router
  .get('/health/ready', [controllers.Health, 'ready'])
  .as('health.ready')
  .use(middleware.access('public'))
router
  .get('/metrics', [controllers.Metrics, 'show'])
  .as('metrics.show')
  .use(middleware.access('public'))

/** Rotas privadas: `GET` lê, os demais métodos gravam (ADR-0049). */
const reads = middleware.access('strictRead')
const writes = middleware.access('strictWrite')
/** Mudanças que só o navegador da sessão pode pedir (ADR-0050): a conta e todo conteúdo público. */
const signedWrites = middleware.access('signedWrite')

/** Rotas que conferem a senha atual: limite por IP e por sessão antes do hash. */
const confirmsPassword = middleware.rateLimit([
  'password_confirmation_ip',
  'password_confirmation_session',
])

/** Rotas de dados do missionário, iguais para o próprio e para o ADMIN. */
function missionaryDataRoutes() {
  router
    .patch('about', [controllers.missionary.About, 'update'])
    .use(signedWrites)
    .use(
      middleware.unsealPiiEnvelope({
        purpose: 'missionary.about.update',
        boundTo: 'session',
        confidentialFields: ['workAddress.zip', 'workAddress.district'],
      })
    )
  router.patch('profile', [controllers.missionary.Profile, 'update']).use(signedWrites)
  router
    .patch('identity', [controllers.missionary.Identity, 'update'])
    .use(signedWrites)
    .use(
      middleware.unsealPiiEnvelope({
        purpose: 'missionary.identity.update',
        boundTo: 'session',
        confidentialFields: ['identityDocument'],
      })
    )
  router
    .patch('work-address', [controllers.missionary.WorkAddress, 'update'])
    .use(signedWrites)
    .use(
      middleware.unsealPiiEnvelope({
        purpose: 'missionary.work_address.update',
        boundTo: 'session',
        confidentialFields: ['zip', 'district'],
      })
    )
  router.get('donation-settings', [controllers.financialConfig.DonationSettings, 'show']).use(reads)
  router
    .patch('donation-settings', [controllers.financialConfig.DonationSettings, 'update'])
    .use(signedWrites)
    .use(confirmsPassword)
    .use(
      middleware.unsealPiiEnvelope({
        purpose: 'missionary.donation_settings.update',
        boundTo: 'session',
        confidentialFields: [
          // NOTE: sigilosa para que um formulário capturado não valha sobre outra versão
          'revision',
          'currentPassword',
          'pix.key',
          'bankTransfer.agency',
          'bankTransfer.accountNumber',
          'bankTransfer.holderName',
          'bankTransfer.holderDocument',
        ],
      })
    )
}

router
  .group(() => {
    router
      .get('security/envelope-key', [controllers.security.EnvelopeKeys, 'show'])
      .use(middleware.access('public'))
      .use(middleware.rateLimit(['envelope_key_ip']))
      .as('security.envelope_key.show')

    // NOTE: os dois cadastros dividem `signup_ip`: alternar o perfil não dá mais vagas
    router
      .post('accounts', [controllers.user.Account, 'store'])
      .use(middleware.access('signedLifecycle'))
      .use(middleware.rateLimit(['signup_ip', 'supporter_signup_browser']))
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.signup',
          boundTo: 'browser',
          confidentialFields: ['email', 'phoneNumber', 'password', 'passwordConfirmation'],
        })
      )
      .use(middleware.rateLimit(['supporter_signup_email']))
    // NOTE: público porque o candidato ainda não tem conta; cria a agência e a
    // comunidade de fé novas no mesmo cadastro
    router
      .post('accounts/missionaries', [controllers.user.MissionaryAccounts, 'store'])
      .use(middleware.access('lifecycle'))
      .use(middleware.rateLimit(['signup_ip', 'missionary_signup_browser']))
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
      .use(middleware.rateLimit(['missionary_signup_email']))
    router
      .get('accounts/username-availability', [controllers.user.UsernameAvailability, 'show'])
      .use(middleware.access('public'))
      .use(middleware.rateLimit(['username_availability_ip', 'username_availability_browser']))
    router.group(() => {
      router.post('media-assets', [controllers.mediaAsset.MediaAssets, 'store']).use(signedWrites)
      router.get('media-assets/:id', [controllers.mediaAsset.MediaAssets, 'show']).use(reads)

      // Upload direto ao storage: reserva + URL pré-assinada, depois confirmação
      // (ação com regra própria — dispara validação e compressão no worker)
      router
        .post('media-assets/uploads', [controllers.mediaAsset.MediaUploads, 'store'])
        .use(signedWrites)
      router
        .post('media-assets/:id/completion', [
          controllers.mediaAsset.MediaUploadCompletions,
          'store',
        ])
        .use(signedWrites)
    })

    // NOTE: listagem e detalhe são públicos (RF 9.3): o visitante anônimo vê o
    // projeto no perfil do missionário, com o mesmo orçamento de rate limit e o
    // mesmo cache HTTP do perfil público, de onde é aberto (ADR-0045). Escrita
    // continua exigindo auth. Tokens são ignorados aqui.
    router
      .resource('impact-projects', controllers.impactProject.ImpactProjects)
      .apiOnly()
      .use(
        ['index', 'show'],
        [middleware.access('public'), middleware.publicRead('public_content')]
      )
      .use(['store', 'update', 'destroy'], signedWrites)

    // NOTE: listagem e detalhe de postagens também são públicos (RF 1.4 /
    // RF 24.3): o visitante lê o perfil do missionário; curtir, comentar e
    // escrever continuam exigindo auth.
    router
      .resource('posts', controllers.post.Posts)
      .apiOnly()
      .use(
        ['index', 'show'],
        [middleware.access('public'), middleware.publicRead('public_content')]
      )
      .use(['store', 'update', 'destroy'], signedWrites)

    // Feed cronológico (RF 4.4.2, RF 5.3): seguidos e, para o missionário, as próprias
    router.get('feed', [controllers.post.Feeds, 'index']).use(middleware.access('jwtLocal'))

    // As leituras públicas acima, como quem está logado as vê (ADR-0049): `isLiked` e o
    // conteúdo do próprio dono ainda em aprovação. A resposta tem o mesmo formato.
    router
      .group(() => {
        router.get('posts', [controllers.post.ViewerPosts, 'index'])
        router.get('posts/:id', [controllers.post.ViewerPosts, 'show'])
        router.get('impact-projects', [controllers.impactProject.ViewerImpactProjects, 'index'])
        router.get('impact-projects/:id', [controllers.impactProject.ViewerImpactProjects, 'show'])
      })
      .prefix('viewer')
      .use(reads)

    router
      .resource('missionary-agencies', controllers.missionary.MissionaryAgencies)
      .apiOnly()
      .use(
        ['index', 'show'],
        [middleware.access('public'), middleware.publicRead('catalog_missionary_agencies')]
      )
      .use(['store', 'update', 'destroy'], signedWrites)

    router
      .resource('faith-communities', controllers.missionary.FaithCommunities)
      .apiOnly()
      .use(
        ['index', 'show'],
        [middleware.access('public'), middleware.publicRead('catalog_faith_communities')]
      )
      .use(['store', 'update', 'destroy'], signedWrites)

    // NOTE: perfil público de missionário — anônimo e só leitura (RF 1.4). O rate
    // limit tem orçamento separado para o servidor do Next que renderiza a página
    // pública com cache (ADR-0036).
    router
      .get('public/missionaries/:username', [controllers.missionary.PublicProfiles, 'show'])
      .use(middleware.access('public'))
      .use(middleware.publicRead('public_profile'))
      .as('public.missionaries.show')

    router
      .get('public/supporters/:username', [controllers.user.PublicSupporters, 'show'])
      .use(middleware.access('public'))
      .use(middleware.publicRead('public_profile'))
      .as('public.supporters.show')

    // NOTE: área de doação pública (RF 1.4, RF 12.2) — mesmo orçamento de rate
    // limit do perfil, de onde ela é aberta; o documento do titular sai mascarado
    router
      .get('public/missionaries/:username/donation', [
        controllers.financialConfig.PublicDonations,
        'show',
      ])
      .use(middleware.access('public'))
      .use(middleware.publicRead('public_donation'))
      .as('public.missionaries.donation')

    router
      .group(() => {
        router
          .post('login', [controllers.auth.AccessTokens, 'store'])
          .use(middleware.access('signedLifecycle'))
          .use(middleware.rateLimit(['login_ip', 'login_browser']))
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'auth.login',
              boundTo: 'browser',
              confidentialFields: ['login', 'password'],
            })
          )
          .use(middleware.rateLimit(['login_email']))
        router
          .delete('logout', [controllers.auth.AccessTokens, 'destroy'])
          .use(middleware.access('signedLifecycle'))
          .use(middleware.rateLimit(['logout_session']))
        // NOTE: as três contam no mesmo limite: conferir e retomar também são renovar
        router
          .group(() => {
            router.post('/', [controllers.auth.RefreshTokens, 'store'])
            router.post('check', [controllers.auth.RefreshChecks, 'store'])
            router.post('resume', [controllers.auth.RefreshResumptions, 'store'])
          })
          .prefix('refresh')
          .use(middleware.access('signedLifecycle'))
          .use(middleware.rateLimit(['refresh_session']))
        router
          .post('forgot-password', [controllers.auth.ForgotPassword, 'store'])
          .use(middleware.access('lifecycle'))
          .use(middleware.rateLimit(['forgot_password_ip', 'forgot_password_browser']))
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'auth.forgot_password',
              confidentialFields: ['login'],
            })
          )
          .use(middleware.rateLimit(['forgot_password_email']))
        router
          .patch('reset-password', [controllers.auth.ResetPassword, 'update'])
          .use(middleware.access('lifecycle'))
          .use(middleware.rateLimit(['reset_password_ip', 'reset_password_browser']))
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'auth.reset_password',
              confidentialFields: ['token', 'newPassword', 'newPasswordConfirmation'],
            })
          )
          .use(middleware.rateLimit(['reset_password_code']))

        router.get('session', [controllers.auth.Sessions, 'show']).use(reads).as('session.show')
        router
          .delete('sessions', [controllers.auth.AllSessions, 'destroy'])
          .use(signedWrites)
          .use(middleware.rateLimit(['logout_all_user']))
      })
      .prefix('auth')
      .as('auth')

    // Interna: o site pergunta se pode dar um identificador anônimo a este navegador,
    // usado só nos limites por navegador (ADR-0047)
    router
      .post('internal/auth/browser-admission', [controllers.auth.BrowserAdmissions, 'store'])
      .use(middleware.access('lifecycle'))
      .use(middleware.bffOnly())
      .use(middleware.rateLimit(['browser_admission_ip']))
      .as('internal.auth.browser_admission.store')

    router.get('account/profile', [controllers.user.Profile, 'show']).use(reads)
    router.patch('account/profile', [controllers.user.Profile, 'update']).use(signedWrites)
    router
      .patch('account/email', [controllers.user.AccountEmail, 'update'])
      .use(signedWrites)
      .use(confirmsPassword)
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.email.update',
          boundTo: 'session',
          confidentialFields: ['email', 'currentPassword'],
        })
      )
    // Encerramento de conta pelo titular (RF 15.5): missionário é desativado, apoiador excluído
    router
      .delete('account', [controllers.user.Account, 'destroy'])
      .use(signedWrites)
      .use(confirmsPassword)
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.close',
          boundTo: 'session',
          confidentialFields: ['currentPassword'],
        })
      )
    router
      .patch('account/password', [controllers.user.AccountPassword, 'update'])
      .use(signedWrites)
      .use(confirmsPassword)
      .use(
        middleware.unsealPiiEnvelope({
          purpose: 'account.password.update',
          boundTo: 'session',
          confidentialFields: ['currentPassword', 'newPassword', 'newPasswordConfirmation'],
        })
      )

    // Rede de conexões (RF 4.4.1, RF 5.2, RF 10.6, RF 11.6): seguir/desseguir
    // missionários públicos por UUID e listas restritas ao titular/ADMIN;
    // contadores atualizados via buffer no Dragonfly (ADR-0044)
    router.group(() => {
      router.get('users/:id/follow', [controllers.user.UserFollows, 'show']).use(reads)
      router.get('users/:id/followers', [controllers.user.Followers, 'index']).use(reads)
      router.get('users/:id/following', [controllers.user.Following, 'index']).use(reads)

      router.post('users/:id/follow', [controllers.user.UserFollows, 'store']).use(writes)
      router.delete('users/:id/follow', [controllers.user.UserFollows, 'destroy']).use(writes)
      router.post('posts/:id/like', [controllers.post.PostLikes, 'store']).use(writes)
      router.delete('posts/:id/like', [controllers.post.PostLikes, 'destroy']).use(writes)
    })

    // NOTE: o missionário edita o próprio perfil; o ADMIN edita o de qualquer um, por id
    router
      .group(() => {
        router.post('profile', [controllers.missionary.Profile, 'store']).use(signedWrites)
        missionaryDataRoutes()
      })
      .prefix('missionaries')
      .as('missionary')

    router.group(missionaryDataRoutes).prefix('missionaries/:id').as('missionary.admin')

    // Análise de cadastros (RF 1.3, ADR-0048): só administradores, pela policy
    router
      .group(() => {
        router
          .get('missionaries', [controllers.admin.MissionaryRegistrations, 'index'])
          .use(reads)
          .as('missionary_registrations.index')
        router
          .post('missionaries/:id/approve', [controllers.admin.MissionaryApprovals, 'store'])
          .use(signedWrites)
          .use(confirmsPassword)
          .use(
            middleware.unsealPiiEnvelope({
              purpose: 'admin.missionary_approval',
              boundTo: 'session',
              // NOTE: o cadastro vai cifrado com a senha: a confirmação vale só para ele
              confidentialFields: ['missionaryId', 'currentPassword'],
            })
          )
          .as('missionary_approvals.store')
      })
      .prefix('admin')
      .as('admin')
  })
  .prefix('/api/v1')
  .as('v1')
