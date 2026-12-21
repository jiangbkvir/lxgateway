import type { platformOrder } from './config/index.js'

export type Platform = typeof platformOrder[number]
export type Quality = '128k' | '320k' | 'flac' | 'flac24bit' | '192k' | 'hires' | 'master' | 'atmos' | 'atmos_plus' | 'spatial' | 'jymaster' | 'jyeffect' | 'sky' | string

export interface RuntimeConfig {
  syncIntervalHours: number
  syncOnStart: boolean
  sourceName: string
  sourceOrigin: string
  lanOrigin: string
  obfuscateSource: boolean
  githubApiUrl: string
  githubToken: string
  downloadProxyTemplate: string
  cacheTtlSeconds: number
  verifyPlayback: boolean
  verifyTimeoutMs: number
  mediaProxy: boolean
  cooldownSeconds: number
  failureThreshold: number
  resolveBudgetMs: number
  requestTimeoutMs: number
  maxParallelCandidates: number
  hedgeDelayMs: number
  alwaysHighestQuality: boolean
  healthScoreHalfLifeHours: number
  maxRecordAgeDays: number
  maxRecordRows: number
}

export interface SourcePlatformInfo {
  name: string
  type?: string
  actions: string[]
  qualitys: string[]
}

export interface SourceEntry {
  key?: string
  sourceKey?: string
  scriptKey?: string | null
  fileName: string
  category: string
  type?: 'auto' | 'custom'
  md5?: string
  customKey?: string
  name: string
  version?: string
  author?: string
  description?: string
  homepage?: string
  enabled: boolean
  addedAt?: string
  platforms: Partial<Record<Platform, SourcePlatformInfo>>
}

export interface HealthInfo {
  failures?: number
  until?: string | null
  lastSuccess?: string | null
  successCount?: number
  failCount?: number
  avgMs?: number
  score?: number
  updatedAt?: string
}

export interface SessionInfo {
  csrf: string
  createdAt: string
  expiresAt: string
}

export interface AdminInfo {
  username: string
  passwordHash: string
  createdAt: string
}

export interface ReleaseInfo {
  tag?: string
  name?: string
  url?: string
  body?: string
  publishedAt?: string
  checkedAt?: string | null
  syncedAt?: string
}

export interface AppState {
  version: number
  runtime: RuntimeConfig | null
  admin: AdminInfo | null
  sourceToken: string | null
  legacySourceRoute: boolean
  release: ReleaseInfo | null
  sources: SourceEntry[]
  health: Record<string, Partial<Record<Platform, HealthInfo>>>
  sessions: Record<string, SessionInfo>
  createdAt: string
}

export interface ResolveAttempt {
  sourceKey: string
  result: string
  durationMs?: number
  error?: string
  quality?: string
  urlHost?: string
  verified?: boolean
  contentType?: string
  contentLength?: number | null
  method?: string
  order?: number
}

export interface ResolveSuccess {
  url: string
  sourceKey: string
  durationMs: number
  quality: string
  urlHost: string
  verified: boolean
  contentType: string
  contentLength: number | null
  method: string
  playlist: boolean
}

export interface ResolveResult {
  code: number
  message?: string
  url?: string
  sourceKey?: string
  requestId?: string
  cached?: boolean
  coalesced?: boolean
  proxied?: boolean
  playlist?: boolean
  requestedQuality?: string | null
  quality?: string
  actualQuality?: string | null
  urlHost?: string
  contentType?: string
  contentLength?: number | null
  verified?: boolean
  attempts?: ResolveAttempt[]
  durationMs?: number
}

export interface MusicInfo {
  type?: string
  musicInfo?: Record<string, unknown>
  [key: string]: unknown
}

export interface ResolveRequest {
  source: Platform
  action: 'musicUrl' | string
  info: MusicInfo
}

export interface MediaSession {
  url: string
  platform: Platform
  refreshContext: ResolveRequest | null
  mediaBase: string
  contentType: string
  playlist: boolean
  expiresAt: number
  refreshing?: boolean
  refreshedAt?: string
}

export interface PlaybackVerification {
  url: string
  contentType: string
  status: number
  playlist: boolean
  contentLength: number
  method: string
  fingerprint?: string
  totalBytes?: number | null
  cached?: boolean
}

export interface GitHubAsset {
  name: string
  browser_download_url: string
  digest?: string
}

export interface GitHubRelease {
  tag_name: string
  name?: string
  html_url?: string
  body?: string
  published_at?: string
  assets?: GitHubAsset[]
}

export interface UpdateRecord {
  time: string
  action?: string
  trigger?: 'auto' | 'manual' | 'startup'
  status: string
  release?: string | null
  message?: string
  error?: string
  added?: number
  removed?: number
  total?: number
  durationMs?: number
  downloadProxy?: string
}

export interface RecordEntry {
  id?: string
  requestId?: string
  time?: string
  source?: string
  action?: string
  quality?: string | null
  actualQuality?: string | null
  song?: string | null
  name?: string | null
  success: boolean
  sourceKey?: string | null
  urlHost?: string | null
  contentType?: string | null
  contentLength?: number | null
  verified?: boolean
  cached?: boolean
  durationMs?: number
  attempts?: ResolveAttempt[]
  clientIp?: string | null
  clientType?: string | null
  clientLabel?: string | null
}
