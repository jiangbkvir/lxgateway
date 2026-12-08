import path from 'node:path'
import crypto from 'node:crypto'
import { config, paths } from '../config/index.js'
import { readState, readRuntimeConfig, updateRuntimeConfig, updateStateHealth, appendRecord } from '../store/index.js'
import { callScript } from '../lx/runtime.js'
import { loadCachedScript } from './script-cache.js'
import { verifyPlaybackUrl } from './playback.js'
import { buildProxiedMediaUrl } from './media-proxy.js'
import { effectiveQualityFor, rankSources, sourceKeyOf, supportsQuality } from './ranking.js'
import type { AppState, HealthInfo, MusicInfo, Platform, ResolveAttempt, ResolveResult, RuntimeConfig, SourceEntry } from '../types.js'

interface CandidateSuccess {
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

interface CacheEntry extends CandidateSuccess {
  storedAt: number
  expires: number
}

interface CandidateOutcome {
  ok: boolean
  aborted?: boolean
  attempt: ResolveAttempt
  success?: CandidateSuccess
  abort?: () => void
}

interface ResolveContext {
  platform: Platform
  action: string
  info: MusicInfo
  quality: string | null
  controller: AbortController
  runtime: RuntimeConfig
  firstAvgMs?: number
}

type RaceContext = Omit<ResolveContext, 'controller'>

type FirstPhase = { phase: 'settled'; value: CandidateOutcome } | { phase: 'hold' }
type RaceSettled = { timeout: true } | { index: number; value: CandidateOutcome | null }

interface RaceResult {
  winner: CandidateSuccess | null
  attempts: ResolveAttempt[]
}

interface ResolveMusicUrlOptions {
  source: Platform
  action: string
  info: MusicInfo
  forceSourceKey?: string | null
  requestId?: string | null
  mediaBase?: string | null
  bypassCache?: boolean
}

interface UncachedOptions extends ResolveMusicUrlOptions {
  id: string
  started: number
  state: AppState
  runtime: RuntimeConfig
  quality: string | null
  song: string
  name: string
  key: string
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<ResolveResult>>()

const sourceKey = (meta: SourceEntry): string => meta.sourceKey ?? sourceKeyOf(meta)

const hostOf = (value: unknown): string => {
  try {
    return new URL(String(value)).host
  } catch {
    return ''
  }
}

const stableStringify = (value: unknown): string => {
  if (value == null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

const cacheKey = (source: Platform, action: string, quality: string | null, info: MusicInfo, release: string): string => crypto.createHash('sha256')
  .update(stableStringify({
    source,
    action,
    quality,
    music: requestMusicKey(info),
    song: requestSongKey(info),
    name: requestFingerprint(info),
    release: release ?? '',
  }))
  .digest('hex')

function musicRecord(info: MusicInfo | null | undefined): Record<string, unknown> {
  if (!info || typeof info !== 'object') return {}
  const nested = info.musicInfo
  return nested && typeof nested === 'object' ? nested as Record<string, unknown> : info as Record<string, unknown>
}

function requestMusicKey(info: MusicInfo | null | undefined): string {
  if (!info || typeof info !== 'object') return ''
  const musicInfo = musicRecord(info)
  return crypto.createHash('sha256').update(stableStringify(musicInfo)).digest('hex').slice(0, 32)
}

function requestFingerprint(info: MusicInfo | null | undefined): string {
  if (!info || typeof info !== 'object') return ''
  const musicInfo = musicRecord(info)
  return String(musicInfo.name ?? musicInfo.songName ?? '').slice(0, 80)
}

function requestSongKey(info: MusicInfo | null | undefined): string {
  if (!info || typeof info !== 'object') return ''
  const musicInfo = musicRecord(info)
  return String(musicInfo.songmid ?? musicInfo.songId ?? musicInfo.id ?? musicInfo.hash ?? '').slice(0, 100)
}

async function loadScript(entry: SourceEntry): Promise<string> {
  if (entry.category === '自定义' && entry.customKey) {
    return loadCachedScript(path.join(paths.custom, entry.customKey))
  }
  const state = await readState()
  const release = state.release?.tag
  const keys = [...new Set([entry.key, entry.sourceKey, entry.scriptKey, entry.fileName].filter((value): value is string => Boolean(value)))]
  for (const key of keys) {
    try {
      return await loadCachedScript(path.join(paths.scripts, release ?? '', key))
    } catch {}
  }
  throw new Error(`脚本不存在：${entry.key}`)
}

function candidatesForPlatform(state: AppState, platform: Platform): SourceEntry[] {
  const seen = new Set<string>()
  const result: SourceEntry[] = []
  for (const item of state.sources) {
    if (!item.enabled || !item.platforms?.[platform]) continue
    const key = sourceKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function updateHealthFromAttempts(platform: Platform, attempts: ResolveAttempt[], success: CandidateSuccess | null, runtime: RuntimeConfig): Promise<void> {
  const now = Date.now()
  const updates: Record<string, HealthInfo> = {}
  const apply = (key: string, mutate: (current: HealthInfo) => HealthInfo) => {
    const current = updates[key] ?? {}
    updates[key] = mutate(current)
  }
  for (const attempt of attempts) {
    if (attempt.result === 'fail') {
      apply(attempt.sourceKey, current => {
        const failures = Number(current.failures ?? 0) + 1
        const failCount = Number(current.failCount ?? 0) + 1
        const cooldownSeconds = Number(runtime.cooldownSeconds ?? config.cooldownSeconds)
        const failureThreshold = Number(runtime.failureThreshold ?? config.failureThreshold)
        const cooldown = cooldownSeconds > 0 && failures >= failureThreshold
        return {
          ...current,
          failures: cooldown ? 0 : failures,
          until: cooldown ? new Date(now + cooldownSeconds * 1000).toISOString() : current.until ?? null,
          failCount,
          score: Math.max(-40, Number(current.score ?? 0) - 8),
        }
      })
    }
  }
  if (success) {
    apply(success.sourceKey, current => {
      const successCount = Number(current.successCount ?? 0) + 1
      const previousAvg = Number(current.avgMs ?? 0)
      const successMs = Number(success.durationMs ?? 0)
      const avgMs = previousAvg ? Math.round((previousAvg * (successCount - 1) + successMs) / successCount) : successMs
      return {
        ...current,
        failures: 0,
        until: null,
        lastSuccess: new Date(now).toISOString(),
        successCount,
        avgMs,
        score: Math.min(80, Number(current.score ?? 0) + 12 + Math.min(12, 3000 / Math.max(1, successMs))),
      }
    })
  }
  return updateStateHealth(platform, updates)
}

async function resolveCandidate(candidate: SourceEntry, context: ResolveContext): Promise<CandidateOutcome> {
  const { platform, action, info, quality, controller, runtime } = context
  const candidateKey = sourceKey(candidate)
  const started = Date.now()
  let call: { result: unknown; abort: () => void } | null = null
  try {
    if (signalAborted(controller)) throw new Error('aborted')
    if (!supportsQuality(candidate, platform, quality)) throw new Error('不支持该音质')
    const effectiveQuality = effectiveQualityFor(candidate, platform, quality) ?? quality ?? ''
    const candidateInfo: MusicInfo = { ...info, type: effectiveQuality }
    const code = await loadScript(candidate)
    if (signalAborted(controller)) throw new Error('aborted')
    const callPromise = callScript({
      code,
      meta: {
        name: candidate.name,
        description: candidate.description ?? '',
        version: candidate.version ?? '',
        author: candidate.author ?? '',
        homepage: candidate.homepage ?? '',
        file: candidate.fileName,
      },
      source: platform,
      action,
      info: candidateInfo,
      timeoutMs: Number(runtime.requestTimeoutMs ?? config.requestTimeoutMs),
      signal: controller.signal,
    })
    call = await callPromise
    if (signalAborted(controller)) throw new Error('aborted')
    if (typeof call.result !== 'string' || !/^https?:/i.test(call.result)) throw new Error('无效播放地址')
    let playUrl = call.result
    let verified = null
    if (runtime.verifyPlayback !== false) {
      verified = await verifyPlaybackUrl(playUrl, {
        timeoutMs: Number(runtime.verifyTimeoutMs ?? config.verifyTimeoutMs),
        signal: controller.signal,
        platform,
      })
      playUrl = verified.url
    }
    if (signalAborted(controller)) throw new Error('aborted')
    return {
      ok: true,
      attempt: {
        sourceKey: candidateKey,
        result: 'success',
        durationMs: Date.now() - started,
        quality: effectiveQuality,
        urlHost: hostOf(playUrl),
        verified: Boolean(verified),
        contentType: verified?.contentType ?? '',
        contentLength: verified?.contentLength ?? null,
        method: verified?.method ?? '',
      },
      success: {
        url: playUrl,
        sourceKey: candidateKey,
        durationMs: Date.now() - started,
        quality: effectiveQuality,
        urlHost: hostOf(playUrl),
        verified: Boolean(verified),
        contentType: verified?.contentType ?? '',
        contentLength: verified?.contentLength ?? null,
        method: verified?.method ?? '',
        playlist: Boolean(verified?.playlist),
      },
      abort: call.abort,
    }
  } catch (error) {
    const detail = error as { name?: string; message?: string }
    const aborted = signalAborted(controller) || /abort/i.test(String(detail?.name ?? detail?.message ?? ''))
    const rawMessage = String(detail?.message ?? error)
    const message = detail?.name === 'PlaybackVerifyError' ? `返回地址不可播放：${rawMessage}` : rawMessage
    return {
      ok: false,
      aborted,
      attempt: {
        sourceKey: candidateKey,
        result: aborted ? 'aborted' : 'fail',
        error: aborted ? '被更快音源取代' : message.slice(0, 300),
        durationMs: Date.now() - started,
      },
      abort: call?.abort,
    }
  }
}

function signalAborted(controller?: AbortController | null): boolean {
  return Boolean(controller?.signal?.aborted)
}

async function raceWithHedge(candidates: SourceEntry[], context: RaceContext, runtime: RuntimeConfig): Promise<RaceResult> {
  const parallelBase = Math.max(1, Math.min(8, Number(runtime.maxParallelCandidates ?? config.maxParallelCandidates)))
  if (parallelBase <= 1 || candidates.length <= 1) {
    return resolveSerial(candidates, context)
  }

  const timeoutMs = Math.max(1000, Number(runtime.requestTimeoutMs ?? config.requestTimeoutMs))
  const historicalAvgMs = Math.max(0, Number(context.firstAvgMs ?? 0))
  // 历史最快的源通常 1~3 秒内返回；给它约 2.5 倍历史耗时的独占窗口，
  // 超过就立即让其余候选并行救场，避免每次失败都硬等 4 秒。
  const holdMs = historicalAvgMs > 0
    ? Math.max(600, Math.min(4000, Math.round(historicalAvgMs * 2.5)))
    : Math.max(500, Math.min(4000, Math.round(timeoutMs * 0.3)))
  const budgetMs = Math.max(holdMs, Number(runtime.resolveBudgetMs ?? config.resolveBudgetMs ?? 22000))
  const hedgeDelayMs = Math.max(0, Math.min(2000, Number(runtime.hedgeDelayMs ?? config.hedgeDelayMs)))
  const deadline = Date.now() + budgetMs
  const attempts = new Map<number, ResolveAttempt>()
  let winner: CandidateSuccess | null = null

  const runOne = async (controller: AbortController, index: number, candidate: SourceEntry): Promise<CandidateOutcome> => {
    const outcome = await resolveCandidate(candidate, { ...context, controller })
    if (outcome?.ok && outcome.success && !winner) {
      winner = outcome.success
      controller.abort()
    }
    if (outcome?.attempt) attempts.set(index, outcome.attempt)
    return outcome
  }

  // 阶段一：第一名独占一个“耐心窗口”，历史最快/最可靠的源通常在这里直接命中，
  // 避免每首歌都无谓地唤醒所有上游音源。
  const firstController = new AbortController()
  const firstTask = runOne(firstController, 0, candidates[0])
  const first = await Promise.race<FirstPhase>([
    firstTask.then(value => ({ phase: 'settled', value })),
    new Promise<FirstPhase>(resolve => setTimeout(() => resolve({ phase: 'hold' }), Math.min(holdMs, budgetMs))),
  ])
  if (!winner && first.phase === 'hold') {
    firstController.abort()
    await firstTask.catch(() => null)
  }
  if (winner) return finalizeRace(attempts, winner)

  // 阶段二：第一名已失败或超时，立即并行救场所有剩余候选，谁的验证先通过就用谁。
  const rescueController = new AbortController()
  const remaining = candidates.slice(1)
  const poolSize = Math.min(remaining.length, 20)
  const entries: Array<{ index: number; task: Promise<CandidateOutcome | null> }> = []
  for (let i = 0; i < poolSize; i++) {
    const task = (async () => {
      if (i > 0 && hedgeDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, Math.min(i * hedgeDelayMs, 4000)))
      }
      if (winner || rescueController.signal.aborted) return null
      return runOne(rescueController, i + 1, remaining[i])
    })().catch(() => null)
    entries.push({ index: i + 1, task })
  }
  let waiting = [...entries]
  let exhausted = false
  while (waiting.length && !winner) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      rescueController.abort()
      exhausted = true
      break
    }
    const settled = await Promise.race<RaceSettled>(
      [
        ...waiting.map(item => item.task.then(value => ({ index: item.index, value }))),
        new Promise<RaceSettled>(resolve => setTimeout(() => resolve({ timeout: true }), remainingMs)),
      ],
    )
    if ('timeout' in settled) {
      rescueController.abort()
      exhausted = true
      break
    }
    const position = waiting.findIndex(item => item.index === settled.index)
    if (position >= 0) waiting.splice(position, 1)
    if (settled.value?.ok && settled.value.success) {
      winner = settled.value.success
      rescueController.abort()
    }
  }
  if (winner || exhausted) {
    // 已经拿到可播放地址或到达总预算，立即返回，不再等待仍在退避/超时的候选。
    return finalizeRace(attempts, winner)
  }
  await Promise.allSettled(entries.map(item => item.task))
  return finalizeRace(attempts, winner)
}

function finalizeRace(attempts: Map<number, ResolveAttempt>, winner: CandidateSuccess | null): RaceResult {
  const ordered = [...attempts.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, attempt]) => attempt)
  return { winner, attempts: ordered }
}

async function resolveSerial(candidates: SourceEntry[], context: RaceContext): Promise<RaceResult> {
  const controller = new AbortController()
  const attempts: ResolveAttempt[] = []
  const deadline = Date.now() + Math.max(1000, Number(context.runtime?.resolveBudgetMs ?? config.resolveBudgetMs ?? 22000))
  for (const candidate of candidates) {
    if (Date.now() >= deadline) break
    const outcome = await resolveCandidate(candidate, { ...context, controller })
    attempts.push({ ...outcome.attempt, order: attempts.length })
    if (outcome.ok && outcome.success) return { winner: outcome.success, attempts }
  }
  return { winner: null, attempts }
}

function presentResult(
  result: ResolveResult,
  source: Platform,
  mediaBase: string | null,
  runtime: RuntimeConfig,
  request: { action?: string; info?: MusicInfo | null } = {},
): ResolveResult {
  if (!result || result.code !== 0 || typeof result.url !== 'string') return result
  if (runtime.mediaProxy === false || !mediaBase) return result
  return {
    ...result,
    url: buildProxiedMediaUrl(mediaBase, result.url, source, {
      contentType: result.contentType,
      playlist: Boolean(result.playlist) || /\.(m3u8?|mpd)(?:[?#]|$)/i.test(result.url),
      refreshContext: request.info ? {
        source,
        action: request.action ?? 'musicUrl',
        info: request.info,
      } : null,
    }),
    proxied: true,
  }
}

export async function resolveMediaRefresh({ source, action = 'musicUrl', info }: { source: Platform; action?: string; info: MusicInfo }): Promise<ResolveResult> {
  return resolveMusicUrl({
    source,
    action,
    info,
    mediaBase: null,
    bypassCache: true,
  })
}

export async function resolveMusicUrl({
  source,
  action,
  info,
  forceSourceKey = null,
  requestId = null,
  mediaBase = null,
  bypassCache = false,
}: ResolveMusicUrlOptions): Promise<ResolveResult> {
  const started = Date.now()
  const id = requestId ?? crypto.randomUUID()
  const quality = info?.type ?? null
  const song = requestSongKey(info)
  const name = requestFingerprint(info)
  const state = await readState()
  const runtime = await readRuntimeConfig()
  const release = state.release?.tag ?? ''
  const key = cacheKey(source, action, quality, info, release)

  const sharedTask = !forceSourceKey && !bypassCache ? inflight.get(key) : null
  if (sharedTask) {
    const shared = await sharedTask
    const presented = presentResult(shared, source, mediaBase, runtime, { action, info })
    if (shared.code !== 0) {
      appendRecord({
        time: new Date().toISOString(), id, source, action, quality, song, name,
        attempts: [{ sourceKey: shared.sourceKey ?? '', result: 'coalesced', error: String(shared.message ?? '没有可用音源').slice(0, 300), durationMs: 0 }],
        success: false,
        sourceKey: shared.sourceKey ?? null,
        urlHost: shared.urlHost ?? '',
        contentType: shared.contentType ?? '',
        contentLength: shared.contentLength ?? null,
        verified: false,
        cached: false,
        durationMs: Date.now() - started,
      })
      return { ...presented, requestId: id, coalesced: true }
    }
    appendRecord({
      time: new Date().toISOString(), id, source, action, quality, song, name,
      attempts: [{ sourceKey: shared.sourceKey ?? '', result: 'coalesced', durationMs: 0 }],
      success: true,
      sourceKey: shared.sourceKey ?? null,
      urlHost: shared.urlHost ?? hostOf(shared.url),
      contentType: shared.contentType ?? '',
      contentLength: shared.contentLength ?? null,
      verified: shared.verified,
      cached: true,
      durationMs: Date.now() - started,
    })
    return { ...presented, requestId: id, cached: true, coalesced: true }
  }

  const task = resolveMusicUrlUncached({ source, action, info, forceSourceKey, id, started, state, runtime, quality, song, name, key, bypassCache })
  if (forceSourceKey) return task.then(result => presentResult(result, source, mediaBase, runtime, { action, info }))
  const pending = task.finally(() => inflight.delete(key))
  inflight.set(key, pending)
  return pending.then(result => presentResult(result, source, mediaBase, runtime, { action, info }))
}

async function resolveMusicUrlUncached({ source, action, info, forceSourceKey, id, started, state, runtime, quality, song, name, key, bypassCache = false }: UncachedOptions): Promise<ResolveResult> {
  const attempts: ResolveAttempt[] = []
  const ttl = Number(runtime.cacheTtlSeconds ?? config.cacheTtlSeconds)
  if (!ttl && !forceSourceKey) cache.clear()
  const cached = bypassCache ? null : cache.get(key)
  if (!forceSourceKey && cached && cached.expires > Date.now()) {
    let cachedUrl = cached.url
    let cacheUsable = true
    let cachedPlaylist = Boolean(cached.playlist)
    let cachedVerified = Boolean(cached.verified)
    if (runtime.verifyPlayback !== false) {
      const checkStarted = Date.now()
      try {
        const ageMs = Date.now() - Number(cached.storedAt ?? 0)
        const verified = await verifyPlaybackUrl(cached.url, {
          timeoutMs: Number(runtime.verifyTimeoutMs ?? config.verifyTimeoutMs),
          platform: source,
          // 缓存地址超过 20 秒后强制重新探测，避免命中 30 秒探测缓存而放过刚过期的地址。
          fresh: ageMs > 20000,
        })
        cachedUrl = verified.url
        cachedPlaylist = Boolean(verified.playlist)
        cachedVerified = true
      } catch (error) {
        cacheUsable = false
        cache.delete(key)
        attempts.push({
          sourceKey: cached.sourceKey,
          result: 'stale',
          error: `缓存地址不可播放：${(error instanceof Error ? error.message : String(error)).slice(0, 240)}`,
          durationMs: Date.now() - checkStarted,
        })
      }
    }
    if (cacheUsable) {
      appendRecord({
        time: new Date().toISOString(), id, source, action, quality, song, name,
        attempts: [{ sourceKey: cached.sourceKey, result: 'cache', durationMs: Date.now() - started }],
        success: true,
        sourceKey: cached.sourceKey,
        urlHost: cached.urlHost ?? hostOf(cachedUrl),
        contentType: cached.contentType ?? '',
        contentLength: cached.contentLength ?? null,
        verified: cachedVerified,
        cached: true,
        durationMs: Date.now() - started,
      })
      return {
        code: 0,
        url: cachedUrl,
        sourceKey: cached.sourceKey,
        requestId: id,
        cached: true,
        playlist: cachedPlaylist,
        quality: cached.quality,
        urlHost: cached.urlHost ?? hostOf(cachedUrl),
        contentType: cached.contentType ?? '',
        contentLength: cached.contentLength ?? null,
        verified: cachedVerified,
      }
    }
  }

  let candidates = candidatesForPlatform(state, source)
  if (forceSourceKey) {
    candidates = candidates.filter(item => sourceKey(item) === forceSourceKey)
    if (!candidates.length) {
      candidates = state.sources.filter(item => sourceKey(item) === forceSourceKey)
    }
  }
  const allCandidates = [...candidates]
  if (!forceSourceKey) {
    candidates = rankSources({ ...state, sources: candidates }, source, quality, runtime, { includeUnavailable: false })
      .map(item => item.source)
  }

  const firstHealth = candidates[0] ? state.health?.[sourceKey(candidates[0])]?.[source] : null
  const context = { platform: source, action, info, quality, runtime, firstAvgMs: Number(firstHealth?.avgMs ?? 0) }
  const shouldRace = !forceSourceKey && runtime.maxParallelCandidates > 1
  const resolved = shouldRace
    ? await raceWithHedge(candidates, context, runtime)
    : await resolveSerial(candidates, context)
  const success = resolved.winner
  attempts.push(...resolved.attempts)

  if (!success && !forceSourceKey) {
    const ranked = new Map(rankSources({ ...state, sources: allCandidates }, source, quality, runtime)
      .map(item => [item.key, item]))
    for (const item of allCandidates) {
      const rank = ranked.get(sourceKey(item))
      if (rank?.coolingDown) attempts.push({ sourceKey: sourceKey(item), result: 'cooldown' })
    }
  }

  if (success && ttl > 0) {
    cache.set(key, { ...success, storedAt: Date.now(), expires: Date.now() + ttl * 1000 })
  }

  await updateHealthFromAttempts(source, attempts, success, runtime)

  appendRecord({
    time: new Date().toISOString(), id, source, action, quality, song, name,
    attempts, success: Boolean(success), sourceKey: success?.sourceKey ?? null,
    urlHost: success?.urlHost ?? '',
    contentType: success?.contentType ?? '',
    contentLength: success?.contentLength ?? null,
    verified: success?.verified,
    cached: false,
    durationMs: Date.now() - started,
  })

  if (!success) return { code: 1, message: '没有可用音源', requestId: id, attempts }
  return {
    code: 0,
    url: success.url,
    sourceKey: success.sourceKey,
    requestId: id,
    attempts,
    cached: false,
    playlist: Boolean(success.playlist),
    quality: success.quality,
    urlHost: success.urlHost,
    contentType: success.contentType,
    contentLength: success.contentLength,
    verified: success.verified,
  }
}

export async function testSource({ sourceKey: targetKey, platform, quality = '128k', info }: {
  sourceKey: string
  platform: Platform
  quality?: string
  info: Record<string, unknown>
}): Promise<ResolveResult> {
  const state = await readState()
  const source = state.sources.find(item => sourceKey(item) === targetKey)
  if (!source) return { code: 1, message: '音源不存在' }
  const result = await resolveMusicUrl({
    source: platform,
    action: 'musicUrl',
    info: { type: quality, musicInfo: info ?? {} },
    forceSourceKey: targetKey,
  })
  return { ...result, durationMs: result.attempts?.reduce((sum, item) => sum + (item.durationMs ?? 0), 0) ?? 0 }
}

export function invalidateCache(): void {
  cache.clear()
  inflight.clear()
}

export function getCacheStats(): { entries: number } {
  return { entries: cache.size }
}
