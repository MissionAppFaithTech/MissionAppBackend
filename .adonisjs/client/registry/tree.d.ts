/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  health: {
    live: typeof routes['health.live']
    ready: typeof routes['health.ready']
  }
  metrics: {
    show: typeof routes['metrics.show']
  }
  v1: {
    security: {
      envelopeKey: {
        show: typeof routes['v1.security.envelope_key.show']
      }
    }
    account: {
      store: typeof routes['v1.account.store']
      destroy: typeof routes['v1.account.destroy']
    }
    missionaryAccounts: {
      store: typeof routes['v1.missionary_accounts.store']
    }
    usernameAvailability: {
      show: typeof routes['v1.username_availability.show']
    }
    mediaAssets: {
      store: typeof routes['v1.media_assets.store']
      show: typeof routes['v1.media_assets.show']
    }
    mediaUploads: {
      store: typeof routes['v1.media_uploads.store']
    }
    mediaUploadCompletions: {
      store: typeof routes['v1.media_upload_completions.store']
    }
    impactProjects: {
      index: typeof routes['v1.impact_projects.index']
      store: typeof routes['v1.impact_projects.store']
      show: typeof routes['v1.impact_projects.show']
      update: typeof routes['v1.impact_projects.update']
      destroy: typeof routes['v1.impact_projects.destroy']
    }
    posts: {
      index: typeof routes['v1.posts.index']
      store: typeof routes['v1.posts.store']
      show: typeof routes['v1.posts.show']
      update: typeof routes['v1.posts.update']
      destroy: typeof routes['v1.posts.destroy']
    }
    feeds: {
      index: typeof routes['v1.feeds.index']
    }
    viewerPosts: {
      index: typeof routes['v1.viewer_posts.index']
      show: typeof routes['v1.viewer_posts.show']
    }
    viewerImpactProjects: {
      index: typeof routes['v1.viewer_impact_projects.index']
      show: typeof routes['v1.viewer_impact_projects.show']
    }
    missionaryAgencies: {
      index: typeof routes['v1.missionary_agencies.index']
      store: typeof routes['v1.missionary_agencies.store']
      show: typeof routes['v1.missionary_agencies.show']
      update: typeof routes['v1.missionary_agencies.update']
      destroy: typeof routes['v1.missionary_agencies.destroy']
    }
    faithCommunities: {
      index: typeof routes['v1.faith_communities.index']
      store: typeof routes['v1.faith_communities.store']
      show: typeof routes['v1.faith_communities.show']
      update: typeof routes['v1.faith_communities.update']
      destroy: typeof routes['v1.faith_communities.destroy']
    }
    public: {
      missionaries: {
        show: typeof routes['v1.public.missionaries.show']
        donation: typeof routes['v1.public.missionaries.donation']
      }
      supporters: {
        show: typeof routes['v1.public.supporters.show']
      }
    }
    auth: {
      accessTokens: {
        store: typeof routes['v1.auth.access_tokens.store']
        destroy: typeof routes['v1.auth.access_tokens.destroy']
      }
      refreshTokens: {
        store: typeof routes['v1.auth.refresh_tokens.store']
      }
      refreshChecks: {
        store: typeof routes['v1.auth.refresh_checks.store']
      }
      refreshResumptions: {
        store: typeof routes['v1.auth.refresh_resumptions.store']
      }
      forgotPassword: {
        store: typeof routes['v1.auth.forgot_password.store']
      }
      resetPassword: {
        update: typeof routes['v1.auth.reset_password.update']
      }
      session: {
        show: typeof routes['v1.auth.session.show']
      }
      allSessions: {
        destroy: typeof routes['v1.auth.all_sessions.destroy']
      }
    }
    internal: {
      auth: {
        browserAdmission: {
          store: typeof routes['v1.internal.auth.browser_admission.store']
        }
      }
    }
    profile: {
      show: typeof routes['v1.profile.show']
      update: typeof routes['v1.profile.update']
    }
    accountEmail: {
      update: typeof routes['v1.account_email.update']
    }
    accountPassword: {
      update: typeof routes['v1.account_password.update']
    }
    userFollows: {
      show: typeof routes['v1.user_follows.show']
      store: typeof routes['v1.user_follows.store']
      destroy: typeof routes['v1.user_follows.destroy']
    }
    followers: {
      index: typeof routes['v1.followers.index']
    }
    following: {
      index: typeof routes['v1.following.index']
    }
    postLikes: {
      store: typeof routes['v1.post_likes.store']
      destroy: typeof routes['v1.post_likes.destroy']
    }
    missionary: {
      profile: {
        store: typeof routes['v1.missionary.profile.store']
        update: typeof routes['v1.missionary.profile.update']
      }
      about: {
        update: typeof routes['v1.missionary.about.update']
      }
      identity: {
        update: typeof routes['v1.missionary.identity.update']
      }
      workAddress: {
        update: typeof routes['v1.missionary.work_address.update']
      }
      donationSettings: {
        show: typeof routes['v1.missionary.donation_settings.show']
        update: typeof routes['v1.missionary.donation_settings.update']
      }
      admin: {
        about: {
          update: typeof routes['v1.missionary.admin.about.update']
        }
        profile: {
          update: typeof routes['v1.missionary.admin.profile.update']
        }
        identity: {
          update: typeof routes['v1.missionary.admin.identity.update']
        }
        workAddress: {
          update: typeof routes['v1.missionary.admin.work_address.update']
        }
        donationSettings: {
          show: typeof routes['v1.missionary.admin.donation_settings.show']
          update: typeof routes['v1.missionary.admin.donation_settings.update']
        }
      }
    }
    admin: {
      missionaryRegistrations: {
        index: typeof routes['v1.admin.missionary_registrations.index']
      }
      missionaryApprovals: {
        store: typeof routes['v1.admin.missionary_approvals.store']
      }
    }
  }
}
