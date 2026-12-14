import crypto from 'node:crypto'
import { config } from '../config/index.js'
import type { HealthInfo, Platform, RuntimeConfig, SourceEntry } from '../types.js'

const QUALITY_LEVEL: Record<string, number> = {
  '128k': 1,
  '192k': 2,
  '320k': 3,
  flac: 4,
  flac24bit: 5,
  hires: 5,
  master: 6,
  atmos: 6,
  atmos_plus: 6,
  spatial: 5,
  jymaster: 6,
  jyeffect: 6,
  sky: 6,
}

export const sourceKeyOf = (source: Pick<SourceEntry, 'category' | 'fileName' | 'name'>): string => `${source.category ?? ''}/${source.fileName ?? ''}/${source.name ?? ''}`

const qualityLevel = (quality: string): number => QUALITY_LEVEL[quality] ?? 4

export function highestQualityFor(source: SourceEntry, platform: Platform): string | null {
  const support = source.platforms?.[platform]?.qualitys ?? []
  let best: string | null = null
  let bestLevel = -1
  for (const candidate of support) {
    const level = qualityLevel(candidate)
    if (level > bestLevel) {
      best = candidate
      bestLevel = level
    }
  }
  return best
}

const highestQualityLevelFor = (source: SourceEntry, platform: Platform): number => {
  const support = source.platforms?.[platform]?.qualitys ?? []
  return support.reduce((max, candidate) => Math.max(max, qualityLevel(candidate)), 0)
}

export function supportsMusicUrl(source: SourceEntry, platform: Platform): boolean {
  const info = source.platforms?.[platform]
  if (!info) return false
  const actions = Array.isArray(info.actions) ? info.actions : []
  return actions.length === 0 || actions.includes('musicUrl')
}

export function effectiveQualityFor(source: SourceEntry, platform: Platform, quality: string | null, alwaysHighestQuality = false): string | null {
  const support = source.platforms?.[platform]?.qualitys ?? []
  if (!support.length) return quality || null
  if (alwaysHighestQuality) return highestQualityFor(source, platform)
  if (!quality) return null
  if (support.includes(quality)) return quality

  const targetLevel = qualityLevel(quality)
  let best: string | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  let bestIsHigher = false
  for (const candidate of support) {
    const distance = Math.abs(qualityLevel(candidate) - targetLevel)
    const higher = qualityLevel(candidate) > targetLevel
    if (
      distance < bestDistance
      || (distance === bestDistance && higher && !bestIsHigher)
      || (distance === bestDistance && higher === bestIsHigher && qualityLevel(candidate) < qualityLevel(best ?? ''))
    ) {
      best = candidate
      bestDistance = distance
      bestIsHigher = higher
    }
  }
  return best
}

export function qualityMatch(source: SourceEntry, platform: Platform, quality: string | null, alwaysHighestQuality = false): number {
  const support = source.platforms?.[platform]?.qualitys ?? []
  if (alwaysHighestQuality) return support.length ? 3 : 1
  if (!quality) return support.length ? 2 : 1
  if (!support.length) return 1
  if (support.includes(quality)) return 3
  return effectiveQualityFor(source, platform, quality) ? 1 : 0
}

export function supportsQuality(source: SourceEntry, platform: Platform, quality: string | null, alwaysHighestQuality = false): boolean {
  return qualityMatch(source, platform, quality, alwaysHighestQuality) > 0
}

export function isCoolingDown(state: RankingState, source: SourceEntry, platform: Platform, now = Date.now()): boolean {
  const health = state.health?.[sourceKeyOf(source)]?.[platform]
  if (!health?.until) return false
  const until = Date.parse(health.until)
  return Number.isFinite(until) && until > now
}

interface RankingState {
  sources: SourceEntry[]
  health: Record<string, Partial<Record<Platform, HealthInfo>>>
}

function healthStats(state: RankingState, source: SourceEntry, platform: Platform, now: number, runtime: Partial<RuntimeConfig>) {
  const current = state.health?.[sourceKeyOf(source)]?.[platform] ?? {}
  const successCount = Math.max(0, Number(current.successCount ?? 0))
  const failCount = Math.max(0, Number(current.failCount ?? 0))
  const total = successCount + failCount
  const smoothedSuccessRate = (successCount + 1) / (total + 2)
  const ageHours = current.lastSuccess
    ? Math.max(0, (now - Date.parse(current.lastSuccess)) / 3600000)
    : Number.POSITIVE_INFINITY
  const halfLife = Math.max(1, Number(runtime?.healthScoreHalfLifeHours ?? config.healthScoreHalfLifeHours))
  const recency = Number.isFinite(ageHours) ? Math.pow(0.5, ageHours / halfLife) : 0
  const avgMs = Math.max(0, Number(current.avgMs ?? 0))
  const speed = avgMs > 0 ? Math.max(0, Math.min(1, (5000 - avgMs) / 4500)) : 0.25
  const lastSuccessAgeMs = current.lastSuccess ? now - Date.parse(current.lastSuccess) : Number.POSITIVE_INFINITY
  const recentSuccess = Number.isFinite(lastSuccessAgeMs) && lastSuccessAgeMs >= 0
    ? Math.max(0, 1 - lastSuccessAgeMs / (10 * 60 * 1000))
    : 0
  return {
    ...current,
    failures: Math.max(0, Number(current.failures ?? 0)),
    successCount,
    failCount,
    total,
    successRate: total ? successCount / total : null,
    smoothedSuccessRate,
    recency,
    avgMs,
    speed,
    recentSuccess,
  }
}

function stableTiebreak(source: SourceEntry): number {
  const digest = crypto.createHash('sha256').update(sourceKeyOf(source)).digest()
  return digest.readUInt32BE(0) / 0xffffffff
}

export function scoreSource(state: RankingState, source: SourceEntry, platform: Platform, quality: string | null, runtime: Partial<RuntimeConfig>, now = Date.now()) {
  const stats = healthStats(state, source, platform, now, runtime)
  const alwaysHighestQuality = Boolean(runtime.alwaysHighestQuality)
  const match = qualityMatch(source, platform, quality, alwaysHighestQuality)
  const qualityScore = match === 3 ? 32 : match === 2 ? 24 : match === 1 ? 12 : -100
  const reliability = stats.smoothedSuccessRate * 45
  const recency = stats.recency * 15
  const speed = stats.speed * 20
  const recentSuccess = stats.recentSuccess * 8
  const healthBoost = Math.max(-6, Math.min(10, Number(stats.score ?? 0) / 8))
  // 最近一次失败应显著降低优先级，避免“曾经很快、现在已失效”的源长时间占据首位。
  const failurePenalty = Math.min(48, Number(stats.failures ?? 0) * 16)
  const coolingPenalty = isCoolingDown(state, source, platform, now) ? 60 : 0
  const score = qualityScore + reliability + recency + speed + recentSuccess + healthBoost - failurePenalty - coolingPenalty
    + stableTiebreak(source) / 1000
  return {
    score,
    stats,
    qualityMatch: match,
    effectiveQuality: effectiveQualityFor(source, platform, quality, alwaysHighestQuality),
    qualityLevel: highestQualityLevelFor(source, platform),
    breakdown: {
      quality: qualityScore,
      reliability: reliability + stableTiebreak(source) / 1000,
      recency,
      speed,
      recentSuccess,
      health: healthBoost,
      failures: -failurePenalty,
      cooldown: -coolingPenalty,
    },
  }
}

export interface RankedSource {
  key: string
  sourceKey: string
  source: SourceEntry
  rank: number | null
  eligible: boolean
  enabled: boolean
  coolingDown: boolean
  qualitySupported: boolean
  qualityMatch: number
  effectiveQuality: string | null
  qualityLevel: number
  skipReason: string
  score: number
  breakdown: Record<string, number>
  successCount: number
  failCount: number
  consecutiveFailures: number
  successRate: number | null
  avgMs: number
  lastSuccess: string | null
  acceleration: number | null
  accelerationPct: number | null
}

export function rankSources(
  state: RankingState,
  platform: Platform,
  quality: string | null,
  runtime: Partial<RuntimeConfig> = {},
  { includeUnavailable = true }: { includeUnavailable?: boolean } = {},
): RankedSource[] {
  const now = Date.now()
  const alwaysHighestQuality = Boolean(runtime.alwaysHighestQuality)
  const avgMs = state.sources
    .filter(source => source.platforms?.[platform])
    .map(source => {
      const health = state.health?.[sourceKeyOf(source)]?.[platform]
      return Number(health?.avgMs ?? 0)
    })
    .filter(value => value > 0)
  const referenceAvgMs = avgMs.length ? avgMs.reduce((sum, value) => sum + value, 0) / avgMs.length : 3000
  const ranked = (state.sources ?? [])
    .filter(source => source.platforms?.[platform] && supportsMusicUrl(source, platform))
    .map<RankedSource>(source => {
      const scored = scoreSource(state, source, platform, quality, runtime, now)
      const coolingDown = isCoolingDown(state, source, platform, now)
      const qualitySupported = supportsQuality(source, platform, quality, alwaysHighestQuality)
      const enabled = source.enabled !== false
      const actionSupported = supportsMusicUrl(source, platform)
      const eligible = enabled && actionSupported && qualitySupported && !coolingDown
      const acceleration = scored.stats.avgMs > 0
        ? Math.max(0, Math.round(referenceAvgMs - scored.stats.avgMs))
        : null
      return {
        key: sourceKeyOf(source),
        sourceKey: sourceKeyOf(source),
        source,
        rank: null,
        eligible,
        enabled,
        coolingDown,
        qualitySupported,
        qualityMatch: scored.qualityMatch,
        effectiveQuality: scored.effectiveQuality,
        qualityLevel: scored.qualityLevel,
        skipReason: !enabled
          ? 'disabled'
          : !actionSupported
            ? 'action'
            : !qualitySupported
              ? 'quality'
              : coolingDown
                ? 'cooldown'
                : '',
        score: scored.score,
        breakdown: scored.breakdown,
        successCount: scored.stats.successCount,
        failCount: scored.stats.failCount,
        consecutiveFailures: scored.stats.failures,
        successRate: scored.stats.successRate,
        avgMs: scored.stats.avgMs,
        lastSuccess: scored.stats.lastSuccess ?? null,
        acceleration,
        accelerationPct: acceleration != null && referenceAvgMs > 0
          ? Math.round((acceleration / referenceAvgMs) * 100)
          : null,
      }
    })
    .sort((left, right) => {
      if (left.eligible !== right.eligible) return left.eligible ? -1 : 1
      if (alwaysHighestQuality && left.qualityLevel !== right.qualityLevel) {
        return right.qualityLevel - left.qualityLevel
      }
      // 失败过的源仍保留为候选，但排到“最近成功”和“尚未尝试”的源之后，
      // 避免一个刚失败、只是历史分高的源继续霸占首位拖慢每次解析。
      const risk = (item: RankedSource): number => item.consecutiveFailures > 0 ? 2 : item.successCount > 0 ? 0 : 1
      if (risk(left) !== risk(right)) return risk(left) - risk(right)
      // 同风险等级时，未经成功验证的新源排在历史成功源之后；避免一次探测失败就把新源压到最底。
      if (left.successCount === 0 && right.successCount > 0) return 1
      if (right.successCount === 0 && left.successCount > 0) return -1
      return right.score - left.score
    })

  let rank = 0
  for (const item of ranked) {
    if (!item.eligible) {
      item.rank = null
      continue
    }
    rank += 1
    item.rank = rank
  }
  return includeUnavailable ? ranked : ranked.filter(item => item.eligible)
}

export function publicRanking(state: RankingState, platform: Platform, quality: string | null, runtime: Partial<RuntimeConfig>) {
  return rankSources(state, platform, quality, runtime).map(item => ({
    key: item.key,
    sourceKey: item.sourceKey,
    rank: item.rank,
    score: Math.round(item.score * 100) / 100,
    acceleration: item.acceleration,
    accelerationPct: item.accelerationPct,
    eligible: item.eligible,
    enabled: item.enabled,
    coolingDown: item.coolingDown,
    qualitySupported: item.qualitySupported,
    qualityMatch: item.qualityMatch,
    effectiveQuality: item.effectiveQuality,
    skipReason: item.skipReason,
    successCount: item.successCount,
    failCount: item.failCount,
    consecutiveFailures: item.consecutiveFailures,
    successRate: item.successRate,
    avgMs: item.avgMs,
    lastSuccess: item.lastSuccess,
    breakdown: item.breakdown,
  }))
}
