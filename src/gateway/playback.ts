import crypto from 'node:crypto'
import { config } from '../config/index.js'
import { buildUpstreamHeaders } from './media-proxy.js'
import type { Platform, PlaybackVerification } from '../types.js'

interface VerifyErrorOptions {
  status?: number
  contentType?: string
}

interface VerifyOptions {
  timeoutMs?: number
  signal?: AbortSignal
  platform?: Platform
  fresh?: boolean
}

interface ProbeOptions {
  timeoutMs: number
  signal?: AbortSignal
  platform?: Platform
}

interface VerificationCacheEntry {
  value?: PlaybackVerification
  error?: string
  details?: { status: number; contentType: string }
  expiresAt: number
}

const verificationCache = new Map<string, VerificationCacheEntry>()
const verificationInflight = new Map<string, Promise<PlaybackVerification>>()

const PLAYLIST_MIMES = new Set([
  'application/mpegurl',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
])

const BINARY_MIMES = new Set([
  'application/download',
  'application/force-download',
  'application/octet-stream',
  'application/x-download',
  'application/x-m4a',
  'application/x-flac',
  'application/x-ogg',
  'binary/octet-stream',
])

const HTML_MIMES = new Set([
  'application/json',
  'application/xhtml+xml',
  'application/xml',
  'text/html',
  'text/json',
  'text/xml',
])

const RETRY_WITHOUT_RANGE = new Set([400, 405, 416, 501])
const POSITIVE_CACHE_MS = 30000
const NEGATIVE_CACHE_MS = 10000
const SNIFF_BYTES = 2048

export class PlaybackVerifyError extends Error {
  status: number
  contentType: string

  constructor(message: string, options: VerifyErrorOptions = {}) {
    super(message)
    this.name = 'PlaybackVerifyError'
    this.status = options.status ?? 0
    this.contentType = options.contentType ?? ''
  }
}

const cacheKeyOf = (url: string): string => crypto.createHash('sha256').update(url).digest('hex')

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizedMime(headers: Headers): string {
  return String(headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
}

function looksLikeDocument(body: Buffer): boolean {
  const head = body.toString('utf8', 0, Math.min(body.length, 512)).replace(/^\uFEFF/, '').trimStart().toLowerCase()
  if (!head) return false
  return head.startsWith('<')
    || head.startsWith('{')
    || head.startsWith('[')
    || head.startsWith('<?xml')
}

function looksLikePlaylist(body: Buffer): boolean {
  const head = body.toString('utf8', 0, Math.min(body.length, 512)).replace(/^\uFEFF/, '').trimStart()
  return head.startsWith('#EXTM3U')
}

function looksLikeAudio(body: Buffer): boolean {
  if (body.length < 4) return false
  if (body.subarray(0, 3).toString('latin1') === 'ID3') return true
  if (body.subarray(0, 4).toString('latin1') === 'fLaC') return true
  if (body.subarray(0, 4).toString('latin1') === 'OggS') return true
  if (body.subarray(0, 4).toString('latin1') === 'RIFF') return true
  if (body.subarray(0, 4).toString('latin1') === 'FORM') return true
  if (body.subarray(0, 4).toString('latin1') === 'wvpk') return true
  if (body.subarray(4, 8).toString('latin1') === 'ftyp') return true
  if (body[0] === 0xff && (body[1] & 0xe0) === 0xe0) return true
  if (body[0] === 0x30 && body[1] === 0x26 && body[2] === 0xb2 && body[3] === 0x75) return true
  if (body.subarray(0, 4).toString('latin1') === 'MAC ') return true
  if (body.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return true
  if (body.subarray(0, 5).toString('latin1') === '#!AMR') return true
  if (body.length >= 377 && body[0] === 0x47 && body[188] === 0x47 && body[376] === 0x47) return true
  return false
}

function isPlaylistPath(url: string): boolean {
  try {
    return /\.m3u8?$/i.test(new URL(url).pathname)
  } catch {
    return false
  }
}

async function readPrefix(response: Response, limit = SNIFF_BYTES): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (size < limit) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value?.length) continue
      const slice = value.subarray(0, limit - size)
      chunks.push(Buffer.from(slice))
      size += slice.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks)
}

function validateResponse(response: Response, body: Buffer, requestedUrl: string): PlaybackVerification {
  const status = response.status
  const contentType = normalizedMime(response.headers)
  const contentLength = Number(response.headers.get('content-length') ?? NaN)
  const finalUrl = response.url || requestedUrl

  if (status !== 200 && status !== 206) {
    throw new PlaybackVerifyError(`HTTP ${status}`, { status, contentType })
  }
  if (Number.isFinite(contentLength) && contentLength === 0) {
    throw new PlaybackVerifyError('响应内容为空', { status, contentType })
  }
  if (!body.length) {
    throw new PlaybackVerifyError('未读取到响应内容', { status, contentType })
  }

  const playlist = isPlaylistPath(finalUrl) || PLAYLIST_MIMES.has(contentType)
  if (playlist) {
    if (!looksLikePlaylist(body)) {
      throw new PlaybackVerifyError('播放列表内容无效', { status, contentType })
    }
    return {
      url: finalUrl,
      contentType,
      status,
      playlist: true,
      contentLength: Number.isFinite(contentLength) ? contentLength : body.length,
      method: 'GET',
    }
  }

  if (HTML_MIMES.has(contentType) || looksLikeDocument(body)) {
    throw new PlaybackVerifyError(contentType ? `返回的是网页而非音频（${contentType}）` : '返回的是网页而非音频', { status, contentType })
  }
  // 只信任 Content-Type 会把「HTTP 200 + audio/* + HTML/JSON」误判为成功。
  // 所有普通音频地址都必须通过真实字节指纹，否则客户端会一直加载但无法播放。
  if (contentType.startsWith('audio/') || contentType.startsWith('video/')) {
    // TS 分片可能只有 4 字节。视频分片按已声明的 MIME 放行；音频仍必须匹配真实音频指纹。
    if (looksLikeAudio(body) || (contentType.startsWith('video/') && body[0] === 0x47)) {
      return {
        url: finalUrl,
        contentType,
        status,
        playlist: false,
        contentLength: Number.isFinite(contentLength) ? contentLength : body.length,
        method: 'GET',
      }
    }
    throw new PlaybackVerifyError('声称为音频但内容不是有效音频', { status, contentType })
  }
  if (contentType === 'text/plain') {
    if (looksLikeAudio(body)) return { url: finalUrl, contentType, status, playlist: false, contentLength: body.length, method: 'GET' }
    if (looksLikePlaylist(body)) return { url: finalUrl, contentType, status, playlist: true, contentLength: body.length, method: 'GET' }
    throw new PlaybackVerifyError('返回的是文本而非音频', { status, contentType })
  }
  if (BINARY_MIMES.has(contentType) || !contentType) {
    if (looksLikePlaylist(body)) return { url: finalUrl, contentType, status, playlist: true, contentLength: body.length, method: 'GET' }
    if (looksLikeAudio(body)) return { url: finalUrl, contentType, status, playlist: false, contentLength: body.length, method: 'GET' }
    throw new PlaybackVerifyError('返回内容不是有效音频', { status, contentType })
  }
  throw new PlaybackVerifyError(`不支持的响应类型：${contentType}`, { status, contentType })
}

async function requestProbe(url: string, { timeoutMs, signal, useRange, platform }: ProbeOptions & { useRange: boolean }): Promise<PlaybackVerification | null> {
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)]
  if (signal) signals.push(signal)
  const combined = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  const headers = buildUpstreamHeaders({
    platform,
    range: useRange ? `bytes=0-${SNIFF_BYTES - 1}` : '',
  })

  let response: Response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: combined,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    if (combined.aborted) throw new PlaybackVerifyError(`探测超时（${timeoutMs}ms）`)
    throw new PlaybackVerifyError(`地址无法访问：${errorMessage(error).slice(0, 160)}`)
  }

  if (RETRY_WITHOUT_RANGE.has(response.status) && useRange) {
    await response.body?.cancel().catch(() => {})
    return null
  }

  let body: Buffer
  try {
    body = await readPrefix(response)
  } catch (error) {
    if (signal?.aborted) throw error
    if (combined.aborted) throw new PlaybackVerifyError(`探测超时（${timeoutMs}ms）`)
    throw new PlaybackVerifyError(`读取响应失败：${errorMessage(error).slice(0, 160)}`)
  }
  return validateResponse(response, body, url)
}

async function probe(url: string, options: ProbeOptions): Promise<PlaybackVerification> {
  const { timeoutMs, signal, platform } = options
  // HEAD 只返回响应头，很多上游会出现「HEAD 正常、GET 返回网页/403」的假成功。
  // 直接读取一小段真实响应体，确认地址当前确实能播放。
  const ranged = await requestProbe(url, { timeoutMs, signal, useRange: true, platform })
  if (ranged) return ranged
  const plain = await requestProbe(url, { timeoutMs, signal, useRange: false, platform })
  if (!plain) throw new PlaybackVerifyError('服务端拒绝探测请求')
  return plain
}

export async function verifyPlaybackUrl(url: string, options: VerifyOptions = {}): Promise<PlaybackVerification> {
  let parsed: URL
  try {
    parsed = new URL(String(url))
  } catch {
    throw new PlaybackVerifyError('无效播放地址')
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new PlaybackVerifyError('仅支持 http(s) 播放地址')

  const timeoutMs = Math.max(500, Number(options.timeoutMs ?? config.verifyTimeoutMs ?? 5000))
  const key = cacheKeyOf(parsed.href)
  const now = Date.now()
  const cached = verificationCache.get(key)
  if (!options.fresh && cached && cached.expiresAt > now) {
    if (cached.error) throw new PlaybackVerifyError(cached.error, cached.details)
    if (cached.value) return { ...cached.value, cached: true }
  }

  const run = async (): Promise<PlaybackVerification> => {
    try {
      const value = await probe(parsed.href, { timeoutMs, signal: options.signal, platform: options.platform })
      verificationCache.set(key, { value, expiresAt: Date.now() + POSITIVE_CACHE_MS })
      return value
    } catch (error) {
      if (!options.signal?.aborted) {
        const verifyError = error as PlaybackVerifyError
        verificationCache.set(key, {
          error: errorMessage(error),
          details: { status: verifyError?.status ?? 0, contentType: verifyError?.contentType ?? '' },
          expiresAt: Date.now() + NEGATIVE_CACHE_MS,
        })
      }
      throw error
    }
  }

  if (options.signal) return run()
  const existing = verificationInflight.get(key)
  if (existing) return existing
  const task = run().finally(() => verificationInflight.delete(key))
  verificationInflight.set(key, task)
  return task
}

export function clearPlaybackVerificationCache() {
  verificationCache.clear()
  verificationInflight.clear()
}

export function getPlaybackVerificationStats() {
  return { entries: verificationCache.size }
}
