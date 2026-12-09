export interface SourcePlatformInfo {
  name: string
  type?: string
  actions: string[]
  qualitys: string[]
}

export interface SourceItem {
  key: string
  sourceKey?: string
  scriptKey?: string
  name: string
  version?: string
  author?: string
  description?: string
  homepage?: string
  category?: string
  type?: 'auto' | 'custom'
  md5?: string
  fileName?: string
  enabled: boolean
  platforms?: Record<string, SourcePlatformInfo>
  custom?: boolean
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

export interface RankItem {
  key: string
  sourceKey?: string
  rank: number | null
  score: number
  acceleration?: number
  accelerationPct?: number
  eligible?: boolean
  enabled?: boolean
  coolingDown?: boolean
  qualitySupported?: boolean
  qualityMatch?: number
  effectiveQuality?: string | null
  skipReason?: string | null
  successCount?: number
  failCount?: number
  successRate?: number | null
  avgMs?: number | null
  lastSuccess?: string | null
}

export interface RankingPayload {
  platform: string
  quality: string | null
  items: RankItem[]
}

export interface RuntimeConfigPayload {
  syncIntervalHours: number
  syncOnStart: boolean
  sourceOrigin: string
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
  healthScoreHalfLifeHours: number
  maxRecordAgeDays: number
  maxRecordRows: number
}

export interface ReleasePayload {
  tag?: string
  name?: string
  url?: string
  publishedAt?: string
  checkedAt?: string | null
  syncedAt?: string | null
}

export interface SyncStatusPayload {
  syncing?: boolean
  running?: boolean
  lastSync?: string | null
  lastCheck?: string | null
  lastSuccessSync?: string | null
  nextSync?: string | null
  status?: string
  message?: string
}

export interface CacheStatsPayload {
  entries?: number
  hits?: number
  misses?: number
}

export interface OverviewPayload {
  release?: ReleasePayload
  sources?: number
  enabled?: number
  health?: Record<string, Record<string, HealthInfo>>
  sync?: SyncStatusPayload
  cache?: CacheStatsPayload
  config?: Partial<RuntimeConfigPayload>
  sourceRoute?: string | null
  resolveRoute?: string | null
  sourceUrl?: string | null
  resolveUrl?: string | null
  legacySourceRoute?: boolean
}

export interface UpdateRecord {
  trigger?: 'auto' | 'manual' | 'startup'
  status?: string
  checkedAt?: string
  finishedAt?: string
  time?: string
  release?: string
  tag?: string
  message?: string
  error?: string
  added?: string[]
  removed?: string[]
  kept?: number
  total?: number
  [key: string]: unknown
}

export interface AttemptRecord {
  sourceKey?: string
  key?: string
  name?: string
  result?: string
  url?: string
  error?: string
  reason?: string
  quality?: string
  elapsedMs?: number
  durationMs?: number
  ms?: number
}

export interface ProcessingRecord {
  requestId?: string
  at?: string
  time?: string
  platform?: string
  quality?: string
  result?: string
  sourceKey?: string
  songId?: string
  songName?: string
  title?: string
  attempts?: AttemptRecord[]
  elapsedMs?: number
  durationMs?: number
  [key: string]: unknown
}
