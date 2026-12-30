/* eslint-disable prettier/prettier */
/// <reference path="../manifest.d.ts" />

import type { ExtractBody, ExtractErrorResponse, ExtractQuery, ExtractQueryForGet, ExtractRawResponse, ExtractResponse, Method, PathWithRegistry, PatternsByMethod, RouteWithRegistry } from '@tuyau/core/types'
import type { InferInput, SimpleError } from '@vinejs/vine/types'
import type { routes } from './index.ts'

export type ParamValue = string | number | bigint | boolean

export interface Registry {
  'health.live': {
    methods: ["GET","HEAD"]
    pattern: '/health/live'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/health_controller').default['live']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/health_controller').default['live']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/health_controller').default['live']>>>
    }
  }
  'health.ready': {
    methods: ["GET","HEAD"]
    pattern: '/health/ready'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/health_controller').default['ready']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/health_controller').default['ready']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/health_controller').default['ready']>>>
    }
  }
  'metrics.show': {
    methods: ["GET","HEAD"]
    pattern: '/metrics'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/metrics_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/metrics_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/metrics_controller').default['show']>>>
    }
  }
  'v1.security.envelope_key.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/security/envelope-key'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security/envelope_keys_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security/envelope_keys_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security/envelope_keys_controller').default['show']>>>
    }
  }
  'v1.account.store': {
    methods: ["POST"]
    pattern: '/api/v1/accounts'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/signup').signupValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/signup').signupValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_accounts.store': {
    methods: ["POST"]
    pattern: '/api/v1/accounts/missionaries'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/missionary_signup').missionarySignupValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/missionary_signup').missionarySignupValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/missionary_accounts_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/missionary_accounts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/missionary_accounts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.username_availability.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/accounts/username-availability'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/user/username_availability').usernameAvailabilityValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/username_availability_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/username_availability_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/username_availability_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.media_assets.store': {
    methods: ["POST"]
    pattern: '/api/v1/media-assets'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/media_asset/register_media_asset').registerMediaAssetValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/media_asset/register_media_asset').registerMediaAssetValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.media_assets.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/media-assets/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/media_asset/media_asset_id').mediaAssetIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/media_asset/media_assets_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.media_uploads.store': {
    methods: ["POST"]
    pattern: '/api/v1/media-assets/uploads'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/media_asset/request_media_upload').requestMediaUploadValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/media_asset/request_media_upload').requestMediaUploadValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/media_asset/media_uploads_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/media_asset/media_uploads_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/media_asset/media_uploads_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.media_upload_completions.store': {
    methods: ["POST"]
    pattern: '/api/v1/media-assets/:id/completion'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/media_asset/media_asset_id').mediaAssetIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/media_asset/media_asset_id').mediaAssetIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/media_asset/media_upload_completions_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/media_asset/media_upload_completions_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/media_asset/media_upload_completions_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.impact_projects.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/impact-projects'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/impact_project/list_impact_projects').listImpactProjectsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.impact_projects.store': {
    methods: ["POST"]
    pattern: '/api/v1/impact-projects'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/impact_project/create_impact_project').createImpactProjectValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/impact_project/create_impact_project').createImpactProjectValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.impact_projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/impact-projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/impact_project/impact_project_id').impactProjectIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.impact_projects.update': {
    methods: ["PUT","PATCH"]
    pattern: '/api/v1/impact-projects/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/impact_project/update_impact_project').updateImpactProjectValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/impact_project/update_impact_project').updateImpactProjectValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.impact_projects.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/impact-projects/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/impact_project/impact_project_id').impactProjectIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/impact_project/impact_project_id').impactProjectIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/impact_projects_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.posts.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/posts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/post/list_posts').listPostsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.posts.store': {
    methods: ["POST"]
    pattern: '/api/v1/posts'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/post/create_post').createPostValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/post/create_post').createPostValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.posts.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/posts/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.posts.update': {
    methods: ["PUT","PATCH"]
    pattern: '/api/v1/posts/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/post/update_post').updatePostValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/post/update_post').updatePostValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.posts.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/posts/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/posts_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.feeds.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/feed'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/post/list_feed').listFeedValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/feeds_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/feeds_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/feeds_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.viewer_posts.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/viewer/posts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/post/list_posts').listPostsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.viewer_posts.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/viewer/posts/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/viewer_posts_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.viewer_impact_projects.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/viewer/impact-projects'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/impact_project/list_impact_projects').listImpactProjectsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.viewer_impact_projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/viewer/impact-projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/impact_project/impact_project_id').impactProjectIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/impact_project/viewer_impact_projects_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_agencies.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/missionary-agencies'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/list_missionary_agencies').listMissionaryAgenciesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_agencies.store': {
    methods: ["POST"]
    pattern: '/api/v1/missionary-agencies'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/create_missionary_agency').createMissionaryAgencyValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/create_missionary_agency').createMissionaryAgencyValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_agencies.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/missionary-agencies/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/missionary_agency_id').missionaryAgencyIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_agencies.update': {
    methods: ["PUT","PATCH"]
    pattern: '/api/v1/missionary-agencies/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_missionary_agency').updateMissionaryAgencyValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_missionary_agency').updateMissionaryAgencyValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary_agencies.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/missionary-agencies/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/missionary_agency_id').missionaryAgencyIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/missionary_agency_id').missionaryAgencyIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/missionary_agencies_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.faith_communities.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/faith-communities'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/list_faith_communities').listFaithCommunitiesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.faith_communities.store': {
    methods: ["POST"]
    pattern: '/api/v1/faith-communities'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/create_faith_community').createFaithCommunityValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/create_faith_community').createFaithCommunityValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.faith_communities.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/faith-communities/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/faith_community_id').faithCommunityIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.faith_communities.update': {
    methods: ["PUT","PATCH"]
    pattern: '/api/v1/faith-communities/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_faith_community').updateFaithCommunityValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_faith_community').updateFaithCommunityValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.faith_communities.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/faith-communities/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/faith_community_id').faithCommunityIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/faith_community_id').faithCommunityIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/faith_communities_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.public.missionaries.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/public/missionaries/:username'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { username: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/shared/public_profile').publicProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/public_profiles_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/public_profiles_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/public_profiles_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.public.supporters.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/public/supporters/:username'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { username: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/shared/public_profile').publicProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/public_supporters_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/public_supporters_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/public_supporters_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.public.missionaries.donation': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/public/missionaries/:username/donation'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { username: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/shared/public_profile').publicProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/financial_config/public_donations_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/financial_config/public_donations_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/financial_config/public_donations_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.auth.access_tokens.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/login'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/login').loginValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/login').loginValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.auth.access_tokens.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/auth/logout'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/logout').logoutValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/logout').logoutValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/access_tokens_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.auth.refresh_tokens.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/refresh'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/refresh_tokens_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/refresh_tokens_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/refresh_tokens_controller').default['store']>>>
    }
  }
  'v1.auth.refresh_checks.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/refresh/check'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/refresh_checks_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/refresh_checks_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/refresh_checks_controller').default['store']>>>
    }
  }
  'v1.auth.refresh_resumptions.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/refresh/resume'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/refresh_resumptions_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/refresh_resumptions_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/refresh_resumptions_controller').default['store']>>>
    }
  }
  'v1.auth.forgot_password.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/forgot-password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/forgot_password').forgotPasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/forgot_password').forgotPasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/forgot_password_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/forgot_password_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/forgot_password_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.auth.reset_password.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/auth/reset-password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/reset_password').resetPasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/reset_password').resetPasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/reset_password_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/reset_password_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/reset_password_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.auth.session.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/auth/session'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/sessions_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/sessions_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/sessions_controller').default['show']>>>
    }
  }
  'v1.auth.all_sessions.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/auth/sessions'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/all_sessions_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/all_sessions_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/all_sessions_controller').default['destroy']>>>
    }
  }
  'v1.internal.auth.browser_admission.store': {
    methods: ["POST"]
    pattern: '/api/v1/internal/auth/browser-admission'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/browser_admissions_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/browser_admissions_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/auth/browser_admissions_controller').default['store']>>>
    }
  }
  'v1.profile.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/account/profile'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['show']>>>
    }
  }
  'v1.profile.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/account/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/update_profile').updateProfileValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/update_profile').updateProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.account_email.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/account/email'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/change_email').changeEmailValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/change_email').changeEmailValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/account_email_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/account_email_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/account_email_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.account.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/account'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/close_account').closeAccountValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/close_account').closeAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/account_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.account_password.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/account/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/change_password').changePasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user/change_password').changePasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/account_password_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/account_password_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/account_password_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.user_follows.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/users/:id/follow'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/user/user_id').userIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.followers.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/users/:id/followers'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/user/list_follows').listFollowsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/followers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/followers_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/followers_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.following.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/users/:id/following'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/user/list_follows').listFollowsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/following_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/following_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/following_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.user_follows.store': {
    methods: ["POST"]
    pattern: '/api/v1/users/:id/follow'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/user_id').userIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/user/user_id').userIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.user_follows.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/users/:id/follow'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user/user_id').userIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/user/user_id').userIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/user/user_follows_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.post_likes.store': {
    methods: ["POST"]
    pattern: '/api/v1/posts/:id/like'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.post_likes.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/posts/:id/like'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/post/post_id').postIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/post/post_likes_controller').default['destroy']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.profile.store': {
    methods: ["POST"]
    pattern: '/api/v1/missionaries/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/create_profile').createMissionaryProfileValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/create_profile').createMissionaryProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.about.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/about'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_about').updateAboutValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_about').updateAboutValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.profile.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_profile').updateProfileValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_profile').updateProfileValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.identity.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/identity'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_identity').updateIdentityValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_identity').updateIdentityValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.work_address.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/work-address'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_work_address').updateWorkAddressValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_work_address').updateWorkAddressValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.donation_settings.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/missionaries/donation-settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.donation_settings.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/donation-settings'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/financial_config/update_donation_settings').updateDonationSettingsValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/financial_config/update_donation_settings').updateDonationSettingsValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.about.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/:id/about'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_about').updateAboutValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_about').updateAboutValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/about_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.profile.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/:id/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_profile').updateProfileValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_profile').updateProfileValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.identity.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/:id/identity'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_identity').updateIdentityValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_identity').updateIdentityValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/identity_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.work_address.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/:id/work-address'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/missionary/update_work_address').updateWorkAddressValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/missionary/update_work_address').updateWorkAddressValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/missionary/work_address_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.donation_settings.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/missionaries/:id/donation-settings'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['show']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.missionary.admin.donation_settings.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/missionaries/:id/donation-settings'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/financial_config/update_donation_settings').updateDonationSettingsValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/financial_config/update_donation_settings').updateDonationSettingsValidator)>|InferInput<(typeof import('#validators/missionary/missionary_id').missionaryIdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/financial_config/donation_settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.admin.missionary_registrations.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/missionaries'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/admin/list_registrations').listRegistrationsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/missionary_registrations_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/missionary_registrations_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/admin/missionary_registrations_controller').default['index']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'v1.admin.missionary_approvals.store': {
    methods: ["POST"]
    pattern: '/api/v1/admin/missionaries/:id/approve'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/approve_missionary').approveMissionaryValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/approve_missionary').approveMissionaryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/missionary_approvals_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/missionary_approvals_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/admin/missionary_approvals_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
}

export namespace Route {
  export type Request<Name extends keyof typeof routes> = RouteWithRegistry.Request<typeof routes, Name>
  export type Response<Name extends keyof typeof routes> = RouteWithRegistry.Response<typeof routes, Name>
  export type Params<Name extends keyof typeof routes> = RouteWithRegistry.Params<typeof routes, Name>
  export type Body<Name extends keyof typeof routes> = RouteWithRegistry.Body<typeof routes, Name>
  export type Query<Name extends keyof typeof routes> = RouteWithRegistry.Query<typeof routes, Name>
  export type Error<Name extends keyof typeof routes> = RouteWithRegistry.Error<typeof routes, Name>
}

export namespace Path {
  export type Request<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Request<typeof routes, M, P>
  export type Response<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Response<typeof routes, M, P>
  export type Params<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Params<typeof routes, M, P>
  export type Body<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Body<typeof routes, M, P>
  export type Query<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Query<typeof routes, M, P>
  export type Error<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Error<typeof routes, M, P>
}
