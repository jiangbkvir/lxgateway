import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { platformReferers, playbackUserAgent } from '../config/index.js'
import type { MediaSession, Platform, ResolveRequest } from '../types.js'

interface MediaUrlOptions {
  refreshContext?: ResolveRequest | null
  mediaBase?: string
  contentType?: string
  playlist?: boolean
}

const sessions = new Map<string, MediaSession>()
const SESSION_TTL_MS = 6 * 3600000
const MAX_SESSIONS = 5000
const HEADER_TIMEOUT_MS = 15000

const CONTENT_EXTENSIONS: Record<string, string> = {
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/wav': '.wav',
  'audio/x-flac': '.flac',
  'audio/x-m4a': '.m4a',
  'audio/x-wav': '.wav',
  'video/mp2t': '.ts',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'application/vnd.apple.mpegurl': '.m3u8',
  'application/x-mpegurl': '.m3u8',
}

const MEDIA_PATH_EXTENSION = /\.(?:aac|ac3|flac|jpe?g|key|m3u8|m4a|m4s|mp3|mp4|mpd|mpeg|mpga|oga|ogg|opus|ts|wav|webm)$/i

export function buildUpstreamHeaders({ platform, range }: { platform?: Platform; range?: string | null } = {}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'audio/*,video/*,application/octet-stream,*/*;q=0.8',
    'Accept-Encoding': 'identity',
    'User-Agent': playbackUserAgent,
  }
  const referer = platform ? platformReferers[platform as keyof typeof platformReferers] : undefined
  if (referer) headers.Referer = referer
  if (range) headers.Range = range
  return headers
}

function pruneSessions() {
  const now = Date.now()
  for (const [id, item] of sessions) {
    if (item.expiresAt <= now) sessions.delete(id)
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value
    if (oldest === undefined) break
    sessions.delete(oldest)
  }
}

export function registerMediaUrl(url: string, platform: Platform, options: MediaUrlOptions = {}): string {
  pruneSessions()
  const id = crypto.randomBytes(18).toString('base64url')
  sessions.set(id, {
    url,
    platform,
    refreshContext: options.refreshContext ?? null,
    mediaBase: options.mediaBase ?? '',
    contentType: options.contentType ?? '',
    playlist: Boolean(options.playlist),
    expiresAt: Date.now() + SESSION_TTL_MS,
  })
  return id
}

export function getMediaSession(id: string): MediaSession | null {
  const key = String(id).replace(MEDIA_PATH_EXTENSION, '')
  const item = sessions.get(key)
  if (!item) return null
  if (item.expiresAt <= Date.now()) {
    sessions.delete(key)
    return null
  }
  return item
}

export function buildProxiedMediaUrl(mediaBase: string, url: string, platform: Platform, options: MediaUrlOptions = {}): string {
  if (!mediaBase) return url
  const base = String(mediaBase).replace(/\/$/, '')
  const id = registerMediaUrl(url, platform, { ...options, mediaBase: base })
  let extension = ''
  if (options.playlist) extension = '.m3u8'
  if (!extension && options.contentType) {
    extension = CONTENT_EXTENSIONS[String(options.contentType).split(';')[0].trim().toLowerCase()] ?? ''
  }
  if (!extension) {
    try { extension = pathExtension(new URL(url).pathname) } catch {}
  }
  return `${base}/${id}${extension}`
}

async function refreshMediaSession(session: MediaSession): Promise<boolean> {
  if (!session.refreshContext || session.refreshing) return false
  session.refreshing = true
  try {
    const { resolveMediaRefresh } = await import('./resolver.js')
    const next = await resolveMediaRefresh(session.refreshContext)
    if (next?.code !== 0 || typeof next.url !== 'string') return false
    session.url = next.url
    session.contentType = next.contentType ?? ''
    session.playlist = Boolean(next.playlist) || /\.m3u8?(?:[?#]|$)/i.test(next.url)
    session.refreshedAt = new Date().toISOString()
    return true
  } catch {
    return false
  } finally {
    session.refreshing = false
  }
}

function pathExtension(pathname: string): string {
  const match = /\.([a-z0-9]{1,8})$/i.exec(String(pathname ?? ''))
  return match ? `.${match[1].toLowerCase()}` : ''
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  })
  res.end(payload)
}

const copyHeader = (upstream: Response, res: ServerResponse, name: string): void => {
  const value = upstream.headers.get(name)
  if (value) res.setHeader(name, value)
}

function isDocumentResponse(upstream: Response): boolean {
  const contentType = String(upstream.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  return contentType === 'text/html'
    || contentType === 'application/xhtml+xml'
    || contentType === 'application/json'
    || contentType === 'application/xml'
    || contentType === 'text/xml'
}

function upstreamContentType(upstream: Response): string {
  return String(upstream.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
}

function looksLikeDocumentChunk(chunk: Uint8Array | undefined): boolean {
  if (!chunk?.length) return false
  const head = Buffer.from(chunk)
    .toString('utf8', 0, Math.min(chunk.length, 512))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase()
  if (!head) return false
  return head.startsWith('<') || head.startsWith('{') || head.startsWith('[') || head.startsWith('<?xml')
}

function looksLikeAudioChunk(chunk: Uint8Array | undefined): boolean {
  if (!chunk || chunk.length < 4) return false
  const body = Buffer.from(chunk)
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

// 部分上游会把过期/拦截页面标成 audio/mpeg 返回 200。
// 在发送响应头前嗅探第一块内容，确认真的是媒体而不是网页。
type BodyReader = ReadableStreamDefaultReader<Uint8Array>
type BodyReadResult = ReadableStreamReadResult<Uint8Array>

async function sniffMediaBody(upstream: Response): Promise<{ reader: BodyReader | null; first: BodyReadResult | null; valid: boolean }> {
  if (!upstream.body) return { reader: null, first: null, valid: false }
  const reader = upstream.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let first: BodyReadResult | null = null
  try {
    while (size < 2048) {
      const chunk = await reader.read()
      if (!first) first = chunk
      if (chunk.done) break
      if (!chunk.value?.length) continue
      chunks.push(chunk.value)
      size += chunk.value.length
    }
  } catch {
    return { reader, first: null, valid: false }
  }
  const prefix = chunks.reduce((buffer, chunk) => Buffer.concat([buffer, Buffer.from(chunk)]), Buffer.alloc(0))
  const playlist = upstreamContentType(upstream).includes('mpegurl') && looksLikePlaylistChunk(prefix)
  const contentType = upstreamContentType(upstream)
  const videoSegment = contentType.startsWith('video/') && prefix[0] === 0x47
  return { reader, first, valid: playlist || videoSegment || (!looksLikeDocumentChunk(prefix) && looksLikeAudioChunk(prefix)) }
}

function looksLikePlaylistChunk(chunk: Uint8Array): boolean {
  return Buffer.from(chunk).toString('utf8', 0, Math.min(chunk.length, 64)).trimStart().startsWith('#EXTM3U')
}

function bodyStreamFrom(reader: BodyReader, first: BodyReadResult | null): Readable {
  return Readable.from((async function* () {
    if (first?.value?.length) yield Buffer.from(first.value)
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value?.length) yield Buffer.from(value)
    }
  })())
}

function proxifyReference(reference: string, baseUrl: string, session: MediaSession): string {
  const value = String(reference ?? '').trim()
  if (!value || value.startsWith('data:') || value.startsWith('blob:')) return reference
  let absolute
  try {
    absolute = new URL(value, baseUrl).href
  } catch {
    return reference
  }
  if (!/^https?:/i.test(absolute) || !session.mediaBase) return absolute
  return buildProxiedMediaUrl(session.mediaBase, absolute, session.platform)
}

function rewritePlaylist(text: string, baseUrl: string, session: MediaSession): string {
  return String(text)
    .split(/\r?\n/)
    .map(line => {
      if (!line.trim()) return line
      if (line.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${proxifyReference(uri, baseUrl, session)}"`)
      }
      return proxifyReference(line, baseUrl, session)
    })
    .join('\n')
}

async function handlePlaylistProxy(req: IncomingMessage, res: ServerResponse, session: MediaSession, upstream: Response): Promise<void> {
  let text: string
  try {
    text = await upstream.text()
  } catch {
    return sendJson(res, 502, { code: 1, message: '读取播放列表失败' })
  }
  if (!/^#EXTM3U/i.test(text.trimStart())) {
    return sendJson(res, 502, { code: 1, message: '上游返回的播放列表无效' })
  }
  const body = Buffer.from(rewritePlaylist(text, upstream.url || session.url, session), 'utf8')
  res.writeHead(upstream.status === 206 ? 200 : upstream.status, {
    'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'X-Accel-Buffering': 'no',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  res.end(body)
}

export async function handleMediaProxy(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { code: 1, message: 'Method Not Allowed' })
  }
  const session = getMediaSession(id)
  if (!session) return sendJson(res, 410, { code: 1, message: '播放链接已过期，请重新解析' })

  const openUpstream = async () => {
    const controller = new AbortController()
    const onClose = () => controller.abort()
    res.once('close', onClose)
    req.once('aborted', onClose)
    const headerTimer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS)
    try {
      const response = await fetch(session.url, {
        method: 'GET',
        headers: buildUpstreamHeaders({ platform: session.platform, range: req.headers.range }),
        redirect: 'follow',
        signal: controller.signal,
      })
      return { response, controller }
    } finally {
      clearTimeout(headerTimer)
    }
  }

  const valid = (upstream: Response): boolean => [200, 206, 416].includes(upstream.status)
    && (session.playlist
      || upstreamContentType(upstream).includes('mpegurl')
      || !isDocumentResponse(upstream))

  let upstream: Response
  let bodyStream: Readable | null = null
  let releaseBody: ReadableStream<Uint8Array> | null | undefined = null
  let isPlaylist = false
  let refreshed = false

  while (true) {
    try {
      ({ response: upstream } = await openUpstream())
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      // 上游短链过期时经常表现为连接被拒绝，尝试刷新一次再继续。
      if (!refreshed && await refreshMediaSession(session)) {
        refreshed = true
        continue
      }
      if (error instanceof Error && error.name === 'AbortError' && !res.writableEnded) {
        return sendJson(res, 504, { code: 1, message: '上游播放地址响应超时' })
      }
      return sendJson(res, 502, { code: 1, message: '上游播放地址不可用' })
    }

    if (!valid(upstream)) {
      const message = isDocumentResponse(upstream)
        ? '上游返回的是网页而非音频'
        : `上游播放地址返回 HTTP ${upstream.status}`
      await upstream.body?.cancel().catch(() => {})
      if (!refreshed && await refreshMediaSession(session)) {
        refreshed = true
        continue
      }
      return sendJson(res, 502, { code: 1, message })
    }

    isPlaylist = session.playlist
      || upstreamContentType(upstream).includes('mpegurl')
      || upstreamContentType(upstream) === 'application/x-mpegurl'
    if (isPlaylist) break

    if (req.method === 'HEAD' || upstream.status === 416 || !upstream.body) {
      releaseBody = upstream.body
      break
    }

    const inspected = await sniffMediaBody(upstream)
    if (inspected.valid && inspected.reader) {
      bodyStream = bodyStreamFrom(inspected.reader, inspected.first)
      break
    }

    await inspected.reader?.cancel().catch(() => {})
    if (!refreshed && await refreshMediaSession(session)) {
      refreshed = true
      continue
    }
    return sendJson(res, 502, { code: 1, message: '上游返回内容不是有效音频' })
  }

  if (isPlaylist) {
    if (upstream.status === 416 || !upstream.body) return sendJson(res, 502, { code: 1, message: '上游播放列表不可用' })
    return handlePlaylistProxy(req, res, session, upstream)
  }

  res.statusCode = upstream.status
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges')
  res.setHeader('X-Accel-Buffering', 'no')
  const contentType = upstreamContentType(upstream)
  const finalContentType = contentType && contentType !== 'application/octet-stream' && contentType !== 'binary/octet-stream'
    ? contentType
    : session.contentType || contentType
  if (finalContentType) res.setHeader('Content-Type', finalContentType)
  copyHeader(upstream, res, 'content-length')
  copyHeader(upstream, res, 'content-range')
  copyHeader(upstream, res, 'content-encoding')
  copyHeader(upstream, res, 'last-modified')
  copyHeader(upstream, res, 'etag')

  if (req.method === 'HEAD' || upstream.status === 416 || !bodyStream) {
    await releaseBody?.cancel().catch(() => {})
    res.end()
    return
  }

  res.flushHeaders?.()
  const stream = bodyStream
  stream.on('error', async () => {
    await upstream.body?.cancel().catch(() => {})
    if (!res.headersSent) res.writeHead(502)
    res.destroy()
  })
  stream.pipe(res)
}
