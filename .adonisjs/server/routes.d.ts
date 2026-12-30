import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'health.live': { paramsTuple?: []; params?: {} }
    'health.ready': { paramsTuple?: []; params?: {} }
    'metrics.show': { paramsTuple?: []; params?: {} }
    'v1.security.envelope_key.show': { paramsTuple?: []; params?: {} }
    'v1.account.store': { paramsTuple?: []; params?: {} }
    'v1.missionary_accounts.store': { paramsTuple?: []; params?: {} }
    'v1.username_availability.show': { paramsTuple?: []; params?: {} }
    'v1.media_assets.store': { paramsTuple?: []; params?: {} }
    'v1.media_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.media_uploads.store': { paramsTuple?: []; params?: {} }
    'v1.media_upload_completions.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.impact_projects.store': { paramsTuple?: []; params?: {} }
    'v1.impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.index': { paramsTuple?: []; params?: {} }
    'v1.posts.store': { paramsTuple?: []; params?: {} }
    'v1.posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.feeds.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.viewer_impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.index': { paramsTuple?: []; params?: {} }
    'v1.missionary_agencies.store': { paramsTuple?: []; params?: {} }
    'v1.missionary_agencies.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.index': { paramsTuple?: []; params?: {} }
    'v1.faith_communities.store': { paramsTuple?: []; params?: {} }
    'v1.faith_communities.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.public.missionaries.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.supporters.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.missionaries.donation': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.auth.access_tokens.store': { paramsTuple?: []; params?: {} }
    'v1.auth.access_tokens.destroy': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_tokens.store': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_checks.store': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_resumptions.store': { paramsTuple?: []; params?: {} }
    'v1.auth.forgot_password.store': { paramsTuple?: []; params?: {} }
    'v1.auth.reset_password.update': { paramsTuple?: []; params?: {} }
    'v1.auth.session.show': { paramsTuple?: []; params?: {} }
    'v1.auth.all_sessions.destroy': { paramsTuple?: []; params?: {} }
    'v1.internal.auth.browser_admission.store': { paramsTuple?: []; params?: {} }
    'v1.profile.show': { paramsTuple?: []; params?: {} }
    'v1.profile.update': { paramsTuple?: []; params?: {} }
    'v1.account_email.update': { paramsTuple?: []; params?: {} }
    'v1.account.destroy': { paramsTuple?: []; params?: {} }
    'v1.account_password.update': { paramsTuple?: []; params?: {} }
    'v1.user_follows.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.followers.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.following.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.user_follows.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.user_follows.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.post_likes.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.post_likes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.profile.store': { paramsTuple?: []; params?: {} }
    'v1.missionary.about.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.profile.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.identity.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.work_address.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.donation_settings.show': { paramsTuple?: []; params?: {} }
    'v1.missionary.donation_settings.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.admin.about.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.profile.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.identity.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.work_address.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.donation_settings.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.donation_settings.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.admin.missionary_registrations.index': { paramsTuple?: []; params?: {} }
    'v1.admin.missionary_approvals.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  GET: {
    'health.live': { paramsTuple?: []; params?: {} }
    'health.ready': { paramsTuple?: []; params?: {} }
    'metrics.show': { paramsTuple?: []; params?: {} }
    'v1.security.envelope_key.show': { paramsTuple?: []; params?: {} }
    'v1.username_availability.show': { paramsTuple?: []; params?: {} }
    'v1.media_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.index': { paramsTuple?: []; params?: {} }
    'v1.posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.feeds.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.viewer_impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.index': { paramsTuple?: []; params?: {} }
    'v1.missionary_agencies.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.index': { paramsTuple?: []; params?: {} }
    'v1.faith_communities.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.public.missionaries.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.supporters.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.missionaries.donation': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.auth.session.show': { paramsTuple?: []; params?: {} }
    'v1.profile.show': { paramsTuple?: []; params?: {} }
    'v1.user_follows.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.followers.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.following.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.donation_settings.show': { paramsTuple?: []; params?: {} }
    'v1.missionary.admin.donation_settings.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.admin.missionary_registrations.index': { paramsTuple?: []; params?: {} }
  }
  HEAD: {
    'health.live': { paramsTuple?: []; params?: {} }
    'health.ready': { paramsTuple?: []; params?: {} }
    'metrics.show': { paramsTuple?: []; params?: {} }
    'v1.security.envelope_key.show': { paramsTuple?: []; params?: {} }
    'v1.username_availability.show': { paramsTuple?: []; params?: {} }
    'v1.media_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.index': { paramsTuple?: []; params?: {} }
    'v1.posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.feeds.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_posts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.viewer_impact_projects.index': { paramsTuple?: []; params?: {} }
    'v1.viewer_impact_projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.index': { paramsTuple?: []; params?: {} }
    'v1.missionary_agencies.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.index': { paramsTuple?: []; params?: {} }
    'v1.faith_communities.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.public.missionaries.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.supporters.show': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.public.missionaries.donation': { paramsTuple: [ParamValue]; params: {'username': ParamValue} }
    'v1.auth.session.show': { paramsTuple?: []; params?: {} }
    'v1.profile.show': { paramsTuple?: []; params?: {} }
    'v1.user_follows.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.followers.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.following.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.donation_settings.show': { paramsTuple?: []; params?: {} }
    'v1.missionary.admin.donation_settings.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.admin.missionary_registrations.index': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'v1.account.store': { paramsTuple?: []; params?: {} }
    'v1.missionary_accounts.store': { paramsTuple?: []; params?: {} }
    'v1.media_assets.store': { paramsTuple?: []; params?: {} }
    'v1.media_uploads.store': { paramsTuple?: []; params?: {} }
    'v1.media_upload_completions.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.impact_projects.store': { paramsTuple?: []; params?: {} }
    'v1.posts.store': { paramsTuple?: []; params?: {} }
    'v1.missionary_agencies.store': { paramsTuple?: []; params?: {} }
    'v1.faith_communities.store': { paramsTuple?: []; params?: {} }
    'v1.auth.access_tokens.store': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_tokens.store': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_checks.store': { paramsTuple?: []; params?: {} }
    'v1.auth.refresh_resumptions.store': { paramsTuple?: []; params?: {} }
    'v1.auth.forgot_password.store': { paramsTuple?: []; params?: {} }
    'v1.internal.auth.browser_admission.store': { paramsTuple?: []; params?: {} }
    'v1.user_follows.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.post_likes.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.profile.store': { paramsTuple?: []; params?: {} }
    'v1.admin.missionary_approvals.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  PUT: {
    'v1.impact_projects.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  PATCH: {
    'v1.impact_projects.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.auth.reset_password.update': { paramsTuple?: []; params?: {} }
    'v1.profile.update': { paramsTuple?: []; params?: {} }
    'v1.account_email.update': { paramsTuple?: []; params?: {} }
    'v1.account_password.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.about.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.profile.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.identity.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.work_address.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.donation_settings.update': { paramsTuple?: []; params?: {} }
    'v1.missionary.admin.about.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.profile.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.identity.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.work_address.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary.admin.donation_settings.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'v1.impact_projects.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.posts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.missionary_agencies.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.faith_communities.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.auth.access_tokens.destroy': { paramsTuple?: []; params?: {} }
    'v1.auth.all_sessions.destroy': { paramsTuple?: []; params?: {} }
    'v1.account.destroy': { paramsTuple?: []; params?: {} }
    'v1.user_follows.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'v1.post_likes.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}