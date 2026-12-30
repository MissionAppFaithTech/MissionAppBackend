/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'health.live': {
    methods: ["GET","HEAD"],
    pattern: '/health/live',
    tokens: [[0,"health"],[0,"live"]],
    types: placeholder as Registry['health.live']['types'],
  },
  'health.ready': {
    methods: ["GET","HEAD"],
    pattern: '/health/ready',
    tokens: [[0,"health"],[0,"ready"]],
    types: placeholder as Registry['health.ready']['types'],
  },
  'metrics.show': {
    methods: ["GET","HEAD"],
    pattern: '/metrics',
    tokens: [[0,"metrics"]],
    types: placeholder as Registry['metrics.show']['types'],
  },
  'v1.security.envelope_key.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/security/envelope-key',
    tokens: [[0,"api"],[0,"v1"],[0,"security"],[0,"envelope-key"]],
    types: placeholder as Registry['v1.security.envelope_key.show']['types'],
  },
  'v1.account.store': {
    methods: ["POST"],
    pattern: '/api/v1/accounts',
    tokens: [[0,"api"],[0,"v1"],[0,"accounts"]],
    types: placeholder as Registry['v1.account.store']['types'],
  },
  'v1.missionary_accounts.store': {
    methods: ["POST"],
    pattern: '/api/v1/accounts/missionaries',
    tokens: [[0,"api"],[0,"v1"],[0,"accounts"],[0,"missionaries"]],
    types: placeholder as Registry['v1.missionary_accounts.store']['types'],
  },
  'v1.username_availability.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/accounts/username-availability',
    tokens: [[0,"api"],[0,"v1"],[0,"accounts"],[0,"username-availability"]],
    types: placeholder as Registry['v1.username_availability.show']['types'],
  },
  'v1.media_assets.store': {
    methods: ["POST"],
    pattern: '/api/v1/media-assets',
    tokens: [[0,"api"],[0,"v1"],[0,"media-assets"]],
    types: placeholder as Registry['v1.media_assets.store']['types'],
  },
  'v1.media_assets.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/media-assets/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"media-assets"],[1,"id"]],
    types: placeholder as Registry['v1.media_assets.show']['types'],
  },
  'v1.media_uploads.store': {
    methods: ["POST"],
    pattern: '/api/v1/media-assets/uploads',
    tokens: [[0,"api"],[0,"v1"],[0,"media-assets"],[0,"uploads"]],
    types: placeholder as Registry['v1.media_uploads.store']['types'],
  },
  'v1.media_upload_completions.store': {
    methods: ["POST"],
    pattern: '/api/v1/media-assets/:id/completion',
    tokens: [[0,"api"],[0,"v1"],[0,"media-assets"],[1,"id"],[0,"completion"]],
    types: placeholder as Registry['v1.media_upload_completions.store']['types'],
  },
  'v1.impact_projects.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/impact-projects',
    tokens: [[0,"api"],[0,"v1"],[0,"impact-projects"]],
    types: placeholder as Registry['v1.impact_projects.index']['types'],
  },
  'v1.impact_projects.store': {
    methods: ["POST"],
    pattern: '/api/v1/impact-projects',
    tokens: [[0,"api"],[0,"v1"],[0,"impact-projects"]],
    types: placeholder as Registry['v1.impact_projects.store']['types'],
  },
  'v1.impact_projects.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/impact-projects/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"impact-projects"],[1,"id"]],
    types: placeholder as Registry['v1.impact_projects.show']['types'],
  },
  'v1.impact_projects.update': {
    methods: ["PUT","PATCH"],
    pattern: '/api/v1/impact-projects/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"impact-projects"],[1,"id"]],
    types: placeholder as Registry['v1.impact_projects.update']['types'],
  },
  'v1.impact_projects.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/impact-projects/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"impact-projects"],[1,"id"]],
    types: placeholder as Registry['v1.impact_projects.destroy']['types'],
  },
  'v1.posts.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/posts',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"]],
    types: placeholder as Registry['v1.posts.index']['types'],
  },
  'v1.posts.store': {
    methods: ["POST"],
    pattern: '/api/v1/posts',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"]],
    types: placeholder as Registry['v1.posts.store']['types'],
  },
  'v1.posts.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/posts/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"],[1,"id"]],
    types: placeholder as Registry['v1.posts.show']['types'],
  },
  'v1.posts.update': {
    methods: ["PUT","PATCH"],
    pattern: '/api/v1/posts/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"],[1,"id"]],
    types: placeholder as Registry['v1.posts.update']['types'],
  },
  'v1.posts.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/posts/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"],[1,"id"]],
    types: placeholder as Registry['v1.posts.destroy']['types'],
  },
  'v1.feeds.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/feed',
    tokens: [[0,"api"],[0,"v1"],[0,"feed"]],
    types: placeholder as Registry['v1.feeds.index']['types'],
  },
  'v1.viewer_posts.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/viewer/posts',
    tokens: [[0,"api"],[0,"v1"],[0,"viewer"],[0,"posts"]],
    types: placeholder as Registry['v1.viewer_posts.index']['types'],
  },
  'v1.viewer_posts.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/viewer/posts/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"viewer"],[0,"posts"],[1,"id"]],
    types: placeholder as Registry['v1.viewer_posts.show']['types'],
  },
  'v1.viewer_impact_projects.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/viewer/impact-projects',
    tokens: [[0,"api"],[0,"v1"],[0,"viewer"],[0,"impact-projects"]],
    types: placeholder as Registry['v1.viewer_impact_projects.index']['types'],
  },
  'v1.viewer_impact_projects.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/viewer/impact-projects/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"viewer"],[0,"impact-projects"],[1,"id"]],
    types: placeholder as Registry['v1.viewer_impact_projects.show']['types'],
  },
  'v1.missionary_agencies.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/missionary-agencies',
    tokens: [[0,"api"],[0,"v1"],[0,"missionary-agencies"]],
    types: placeholder as Registry['v1.missionary_agencies.index']['types'],
  },
  'v1.missionary_agencies.store': {
    methods: ["POST"],
    pattern: '/api/v1/missionary-agencies',
    tokens: [[0,"api"],[0,"v1"],[0,"missionary-agencies"]],
    types: placeholder as Registry['v1.missionary_agencies.store']['types'],
  },
  'v1.missionary_agencies.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/missionary-agencies/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"missionary-agencies"],[1,"id"]],
    types: placeholder as Registry['v1.missionary_agencies.show']['types'],
  },
  'v1.missionary_agencies.update': {
    methods: ["PUT","PATCH"],
    pattern: '/api/v1/missionary-agencies/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"missionary-agencies"],[1,"id"]],
    types: placeholder as Registry['v1.missionary_agencies.update']['types'],
  },
  'v1.missionary_agencies.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/missionary-agencies/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"missionary-agencies"],[1,"id"]],
    types: placeholder as Registry['v1.missionary_agencies.destroy']['types'],
  },
  'v1.faith_communities.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/faith-communities',
    tokens: [[0,"api"],[0,"v1"],[0,"faith-communities"]],
    types: placeholder as Registry['v1.faith_communities.index']['types'],
  },
  'v1.faith_communities.store': {
    methods: ["POST"],
    pattern: '/api/v1/faith-communities',
    tokens: [[0,"api"],[0,"v1"],[0,"faith-communities"]],
    types: placeholder as Registry['v1.faith_communities.store']['types'],
  },
  'v1.faith_communities.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/faith-communities/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"faith-communities"],[1,"id"]],
    types: placeholder as Registry['v1.faith_communities.show']['types'],
  },
  'v1.faith_communities.update': {
    methods: ["PUT","PATCH"],
    pattern: '/api/v1/faith-communities/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"faith-communities"],[1,"id"]],
    types: placeholder as Registry['v1.faith_communities.update']['types'],
  },
  'v1.faith_communities.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/faith-communities/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"faith-communities"],[1,"id"]],
    types: placeholder as Registry['v1.faith_communities.destroy']['types'],
  },
  'v1.public.missionaries.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/public/missionaries/:username',
    tokens: [[0,"api"],[0,"v1"],[0,"public"],[0,"missionaries"],[1,"username"]],
    types: placeholder as Registry['v1.public.missionaries.show']['types'],
  },
  'v1.public.supporters.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/public/supporters/:username',
    tokens: [[0,"api"],[0,"v1"],[0,"public"],[0,"supporters"],[1,"username"]],
    types: placeholder as Registry['v1.public.supporters.show']['types'],
  },
  'v1.public.missionaries.donation': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/public/missionaries/:username/donation',
    tokens: [[0,"api"],[0,"v1"],[0,"public"],[0,"missionaries"],[1,"username"],[0,"donation"]],
    types: placeholder as Registry['v1.public.missionaries.donation']['types'],
  },
  'v1.auth.access_tokens.store': {
    methods: ["POST"],
    pattern: '/api/v1/auth/login',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"login"]],
    types: placeholder as Registry['v1.auth.access_tokens.store']['types'],
  },
  'v1.auth.access_tokens.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/auth/logout',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"logout"]],
    types: placeholder as Registry['v1.auth.access_tokens.destroy']['types'],
  },
  'v1.auth.refresh_tokens.store': {
    methods: ["POST"],
    pattern: '/api/v1/auth/refresh',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"refresh"]],
    types: placeholder as Registry['v1.auth.refresh_tokens.store']['types'],
  },
  'v1.auth.refresh_checks.store': {
    methods: ["POST"],
    pattern: '/api/v1/auth/refresh/check',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"refresh"],[0,"check"]],
    types: placeholder as Registry['v1.auth.refresh_checks.store']['types'],
  },
  'v1.auth.refresh_resumptions.store': {
    methods: ["POST"],
    pattern: '/api/v1/auth/refresh/resume',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"refresh"],[0,"resume"]],
    types: placeholder as Registry['v1.auth.refresh_resumptions.store']['types'],
  },
  'v1.auth.forgot_password.store': {
    methods: ["POST"],
    pattern: '/api/v1/auth/forgot-password',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"forgot-password"]],
    types: placeholder as Registry['v1.auth.forgot_password.store']['types'],
  },
  'v1.auth.reset_password.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/auth/reset-password',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"reset-password"]],
    types: placeholder as Registry['v1.auth.reset_password.update']['types'],
  },
  'v1.auth.session.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/auth/session',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"session"]],
    types: placeholder as Registry['v1.auth.session.show']['types'],
  },
  'v1.auth.all_sessions.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/auth/sessions',
    tokens: [[0,"api"],[0,"v1"],[0,"auth"],[0,"sessions"]],
    types: placeholder as Registry['v1.auth.all_sessions.destroy']['types'],
  },
  'v1.internal.auth.browser_admission.store': {
    methods: ["POST"],
    pattern: '/api/v1/internal/auth/browser-admission',
    tokens: [[0,"api"],[0,"v1"],[0,"internal"],[0,"auth"],[0,"browser-admission"]],
    types: placeholder as Registry['v1.internal.auth.browser_admission.store']['types'],
  },
  'v1.profile.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/account/profile',
    tokens: [[0,"api"],[0,"v1"],[0,"account"],[0,"profile"]],
    types: placeholder as Registry['v1.profile.show']['types'],
  },
  'v1.profile.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/account/profile',
    tokens: [[0,"api"],[0,"v1"],[0,"account"],[0,"profile"]],
    types: placeholder as Registry['v1.profile.update']['types'],
  },
  'v1.account_email.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/account/email',
    tokens: [[0,"api"],[0,"v1"],[0,"account"],[0,"email"]],
    types: placeholder as Registry['v1.account_email.update']['types'],
  },
  'v1.account.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/account',
    tokens: [[0,"api"],[0,"v1"],[0,"account"]],
    types: placeholder as Registry['v1.account.destroy']['types'],
  },
  'v1.account_password.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/account/password',
    tokens: [[0,"api"],[0,"v1"],[0,"account"],[0,"password"]],
    types: placeholder as Registry['v1.account_password.update']['types'],
  },
  'v1.user_follows.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/users/:id/follow',
    tokens: [[0,"api"],[0,"v1"],[0,"users"],[1,"id"],[0,"follow"]],
    types: placeholder as Registry['v1.user_follows.show']['types'],
  },
  'v1.followers.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/users/:id/followers',
    tokens: [[0,"api"],[0,"v1"],[0,"users"],[1,"id"],[0,"followers"]],
    types: placeholder as Registry['v1.followers.index']['types'],
  },
  'v1.following.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/users/:id/following',
    tokens: [[0,"api"],[0,"v1"],[0,"users"],[1,"id"],[0,"following"]],
    types: placeholder as Registry['v1.following.index']['types'],
  },
  'v1.user_follows.store': {
    methods: ["POST"],
    pattern: '/api/v1/users/:id/follow',
    tokens: [[0,"api"],[0,"v1"],[0,"users"],[1,"id"],[0,"follow"]],
    types: placeholder as Registry['v1.user_follows.store']['types'],
  },
  'v1.user_follows.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/users/:id/follow',
    tokens: [[0,"api"],[0,"v1"],[0,"users"],[1,"id"],[0,"follow"]],
    types: placeholder as Registry['v1.user_follows.destroy']['types'],
  },
  'v1.post_likes.store': {
    methods: ["POST"],
    pattern: '/api/v1/posts/:id/like',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"],[1,"id"],[0,"like"]],
    types: placeholder as Registry['v1.post_likes.store']['types'],
  },
  'v1.post_likes.destroy': {
    methods: ["DELETE"],
    pattern: '/api/v1/posts/:id/like',
    tokens: [[0,"api"],[0,"v1"],[0,"posts"],[1,"id"],[0,"like"]],
    types: placeholder as Registry['v1.post_likes.destroy']['types'],
  },
  'v1.missionary.profile.store': {
    methods: ["POST"],
    pattern: '/api/v1/missionaries/profile',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"profile"]],
    types: placeholder as Registry['v1.missionary.profile.store']['types'],
  },
  'v1.missionary.about.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/about',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"about"]],
    types: placeholder as Registry['v1.missionary.about.update']['types'],
  },
  'v1.missionary.profile.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/profile',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"profile"]],
    types: placeholder as Registry['v1.missionary.profile.update']['types'],
  },
  'v1.missionary.identity.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/identity',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"identity"]],
    types: placeholder as Registry['v1.missionary.identity.update']['types'],
  },
  'v1.missionary.work_address.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/work-address',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"work-address"]],
    types: placeholder as Registry['v1.missionary.work_address.update']['types'],
  },
  'v1.missionary.donation_settings.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/missionaries/donation-settings',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"donation-settings"]],
    types: placeholder as Registry['v1.missionary.donation_settings.show']['types'],
  },
  'v1.missionary.donation_settings.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/donation-settings',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[0,"donation-settings"]],
    types: placeholder as Registry['v1.missionary.donation_settings.update']['types'],
  },
  'v1.missionary.admin.about.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/:id/about',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"about"]],
    types: placeholder as Registry['v1.missionary.admin.about.update']['types'],
  },
  'v1.missionary.admin.profile.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/:id/profile',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"profile"]],
    types: placeholder as Registry['v1.missionary.admin.profile.update']['types'],
  },
  'v1.missionary.admin.identity.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/:id/identity',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"identity"]],
    types: placeholder as Registry['v1.missionary.admin.identity.update']['types'],
  },
  'v1.missionary.admin.work_address.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/:id/work-address',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"work-address"]],
    types: placeholder as Registry['v1.missionary.admin.work_address.update']['types'],
  },
  'v1.missionary.admin.donation_settings.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/missionaries/:id/donation-settings',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"donation-settings"]],
    types: placeholder as Registry['v1.missionary.admin.donation_settings.show']['types'],
  },
  'v1.missionary.admin.donation_settings.update': {
    methods: ["PATCH"],
    pattern: '/api/v1/missionaries/:id/donation-settings',
    tokens: [[0,"api"],[0,"v1"],[0,"missionaries"],[1,"id"],[0,"donation-settings"]],
    types: placeholder as Registry['v1.missionary.admin.donation_settings.update']['types'],
  },
  'v1.admin.missionary_registrations.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/admin/missionaries',
    tokens: [[0,"api"],[0,"v1"],[0,"admin"],[0,"missionaries"]],
    types: placeholder as Registry['v1.admin.missionary_registrations.index']['types'],
  },
  'v1.admin.missionary_approvals.store': {
    methods: ["POST"],
    pattern: '/api/v1/admin/missionaries/:id/approve',
    tokens: [[0,"api"],[0,"v1"],[0,"admin"],[0,"missionaries"],[1,"id"],[0,"approve"]],
    types: placeholder as Registry['v1.admin.missionary_approvals.store']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}
