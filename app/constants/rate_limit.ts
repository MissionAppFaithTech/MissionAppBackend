import type { PacePolicy, WindowPolicy } from '#types/services/shared/rate_limit'

const LOGIN_MESSAGE = 'Muitas tentativas de entrada. Tente novamente em instantes.'
const SIGNUP_MESSAGE = 'Muitas tentativas de cadastro. Tente novamente mais tarde.'
const USERNAME_MESSAGE =
  'Muitas tentativas para consultar disponibilidade de username. Tente novamente em instantes.'
const CATALOG_MESSAGE = 'Muitas consultas ao catálogo. Tente novamente em instantes.'
const USER_MESSAGE = 'Muitas requisições em sequência. Tente novamente em instantes.'
const FORGOT_PASSWORD_MESSAGE =
  'Muitos pedidos de redefinição de senha. Tente novamente mais tarde.'
const RESET_PASSWORD_MESSAGE = 'Muitas tentativas de redefinir a senha. Tente novamente mais tarde.'
export const PASSWORD_CONFIRMATION_MESSAGE =
  'Muitas confirmações de senha em sequência. Tente novamente mais tarde.'
const LOGOUT_MESSAGE = 'Muitos pedidos para sair em sequência. Tente novamente em instantes.'

const MINUTE = 60

/**
 * Limites de produção por ritmo contínuo (ADR-0047). Os tetos por IP são altos
 * porque uma igreja inteira pode sair pelo mesmo endereço; quem segura uma
 * pessoa sozinha são os limites por usuário, e-mail e navegador. Cada valor
 * pode ser trocado sem deploy de código por `RATE_LIMIT_OVERRIDES`.
 */
export const PACE_POLICIES = {
  login_ip: {
    perMinute: 8_000,
    burst: 100,
    subject: 'ip',
    fallback: 'deny',
    message: LOGIN_MESSAGE,
  },
  // NOTE: os dois cadastros usam esta política: alternar o perfil não dá mais vagas
  signup_ip: {
    perMinute: 8_000,
    burst: 100,
    subject: 'ip',
    fallback: 'deny',
    message: SIGNUP_MESSAGE,
  },
  username_availability_ip: {
    perMinute: 20_000,
    burst: 250,
    subject: 'ip',
    fallback: 'deny',
    message: USERNAME_MESSAGE,
  },
  envelope_key_ip: {
    perMinute: 20_000,
    burst: 250,
    subject: 'ip',
    fallback: 'local',
    message: 'Muitas requisições à chave pública de criptografia. Tente novamente em instantes.',
  },
  browser_admission_ip: {
    perMinute: 20_000,
    burst: 250,
    subject: 'ip',
    fallback: 'deny',
    message: 'Muitos acessos em sequência. Tente novamente em instantes.',
  },
  public_profile: {
    perMinute: 60_000,
    burst: 500,
    subject: 'ip',
    fallback: 'local',
    message: 'Muitas consultas a perfis públicos. Tente novamente em instantes.',
  },
  public_content: {
    perMinute: 60_000,
    burst: 500,
    subject: 'ip',
    fallback: 'local',
    message: 'Muitas consultas a publicações. Tente novamente em instantes.',
  },
  public_donation: {
    perMinute: 24_000,
    burst: 200,
    subject: 'ip',
    fallback: 'local',
    message: 'Muitas consultas aos dados de doação. Tente novamente em instantes.',
  },
  catalog_faith_communities: {
    perMinute: 30_000,
    burst: 250,
    subject: 'ip',
    fallback: 'local',
    message: CATALOG_MESSAGE,
  },
  catalog_missionary_agencies: {
    perMinute: 30_000,
    burst: 250,
    subject: 'ip',
    fallback: 'local',
    message: CATALOG_MESSAGE,
  },
  session_check: {
    perMinute: 30,
    burst: 5,
    subject: 'user',
    fallback: 'local',
    message: USER_MESSAGE,
  },
  refresh_session: {
    perMinute: 10,
    burst: 3,
    subject: 'session',
    fallback: 'deny',
    message: 'Muitas renovações em sequência. Tente novamente em instantes.',
  },
  user_read: {
    perMinute: 1_200,
    burst: 20,
    subject: 'user',
    fallback: 'local',
    message: USER_MESSAGE,
  },
  user_engagement: {
    perMinute: 180,
    burst: 10,
    subject: 'user',
    // NOTE: curtir e seguir continuam sem o Dragonfly principal (ADR-0051)
    fallback: 'local',
    message: 'Muitas ações em sequência. Tente novamente em instantes.',
  },
  user_write: {
    perMinute: 120,
    burst: 8,
    subject: 'user',
    fallback: 'deny',
    message: USER_MESSAGE,
  },
  user_upload_start: {
    perMinute: 30,
    burst: 4,
    subject: 'user',
    fallback: 'deny',
    message: 'Muitos envios de imagem em sequência. Tente novamente em instantes.',
  },
  user_upload_completion: {
    perMinute: 60,
    burst: 8,
    subject: 'user',
    fallback: 'deny',
    message: 'Muitos envios de imagem em sequência. Tente novamente em instantes.',
  },
} as const satisfies Record<string, PacePolicy>

/**
 * Limites de produção por janela fixa (ADR-0047), para poucas tentativas por
 * identidade. E-mails existentes e inexistentes contam igual: um 429 nunca
 * revela se há conta.
 */
export const WINDOW_POLICIES = {
  login_email: {
    limit: 10,
    windowSeconds: 5 * MINUTE,
    subject: 'email',
    fallback: 'deny',
    message: LOGIN_MESSAGE,
  },
  login_browser: {
    limit: 15,
    windowSeconds: 5 * MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: LOGIN_MESSAGE,
  },
  supporter_signup_email: {
    limit: 3,
    windowSeconds: 15 * MINUTE,
    subject: 'email',
    fallback: 'deny',
    message: SIGNUP_MESSAGE,
  },
  supporter_signup_browser: {
    limit: 10,
    windowSeconds: 15 * MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: SIGNUP_MESSAGE,
  },
  missionary_signup_email: {
    limit: 3,
    windowSeconds: 30 * MINUTE,
    subject: 'email',
    fallback: 'deny',
    message: SIGNUP_MESSAGE,
  },
  missionary_signup_browser: {
    limit: 5,
    windowSeconds: 30 * MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: SIGNUP_MESSAGE,
  },
  username_availability_browser: {
    limit: 30,
    windowSeconds: MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: USERNAME_MESSAGE,
  },
  forgot_password_ip: {
    limit: 300,
    windowSeconds: 15 * MINUTE,
    subject: 'ip',
    fallback: 'deny',
    message: FORGOT_PASSWORD_MESSAGE,
  },
  forgot_password_browser: {
    limit: 5,
    windowSeconds: 15 * MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: FORGOT_PASSWORD_MESSAGE,
  },
  forgot_password_email: {
    limit: 3,
    windowSeconds: 15 * MINUTE,
    subject: 'email',
    fallback: 'deny',
    message: FORGOT_PASSWORD_MESSAGE,
  },
  reset_password_ip: {
    limit: 600,
    windowSeconds: 15 * MINUTE,
    subject: 'ip',
    fallback: 'deny',
    message: RESET_PASSWORD_MESSAGE,
  },
  reset_password_browser: {
    limit: 5,
    windowSeconds: 15 * MINUTE,
    subject: 'browser',
    fallback: 'deny',
    message: RESET_PASSWORD_MESSAGE,
  },
  reset_password_code: {
    limit: 5,
    windowSeconds: 15 * MINUTE,
    subject: 'code',
    fallback: 'deny',
    message: RESET_PASSWORD_MESSAGE,
  },
  password_confirmation_ip: {
    limit: 600,
    windowSeconds: 15 * MINUTE,
    subject: 'ip',
    fallback: 'deny',
    message: PASSWORD_CONFIRMATION_MESSAGE,
  },
  password_confirmation_session: {
    limit: 20,
    windowSeconds: 15 * MINUTE,
    subject: 'session',
    fallback: 'deny',
    message: PASSWORD_CONFIRMATION_MESSAGE,
  },
  logout_session: {
    limit: 5,
    windowSeconds: MINUTE,
    subject: 'session',
    fallback: 'allow',
    message: LOGOUT_MESSAGE,
  },
  logout_all_user: {
    limit: 5,
    windowSeconds: MINUTE,
    subject: 'user',
    fallback: 'allow',
    message: LOGOUT_MESSAGE,
  },
} as const satisfies Record<string, WindowPolicy>

export type PacePolicyName = keyof typeof PACE_POLICIES
export type WindowPolicyName = keyof typeof WINDOW_POLICIES
export type RateLimitPolicyName = PacePolicyName | WindowPolicyName

/** Leituras públicas: por IP do visitante ou pelo orçamento do servidor do site. */
export type PublicReadPolicyName = Extract<PacePolicyName, `public_${string}` | `catalog_${string}`>

/**
 * Rotas em que o usuário logado não conta em `user_read` (GET) ou `user_write`
 * (demais métodos). `null`: a rota já tem política própria, declarada em
 * `start/routes.ts`, e não desconta também das escritas comuns.
 */
export const USER_POLICY_BY_ROUTE: Readonly<Record<string, PacePolicyName | null>> = {
  'v1.auth.session.show': 'session_check',
  'v1.user_follows.store': 'user_engagement',
  'v1.user_follows.destroy': 'user_engagement',
  'v1.post_likes.store': 'user_engagement',
  'v1.post_likes.destroy': 'user_engagement',
  'v1.media_uploads.store': 'user_upload_start',
  'v1.media_upload_completions.store': 'user_upload_completion',
  'v1.auth.access_tokens.store': null,
  'v1.auth.access_tokens.destroy': null,
  'v1.auth.all_sessions.destroy': null,
  'v1.auth.forgot_password.store': null,
  'v1.auth.reset_password.update': null,
  'v1.internal.auth.browser_admission.store': null,
  'v1.account.store': null,
  'v1.missionary_accounts.store': null,
  'v1.account.destroy': null,
  'v1.account_email.update': null,
  'v1.account_password.update': null,
  'v1.missionary.donation_settings.update': null,
  'v1.missionary.admin.donation_settings.update': null,
}
