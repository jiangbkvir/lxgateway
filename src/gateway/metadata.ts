import type { MusicInfo, Platform } from '../types.js'

export interface LyricResult {
  code: number
  message?: string
  lyric: string
  tlyric?: string | null
  rlyric?: string | null
  lxlyric?: string | null
  provider?: string
}

export interface PicResult {
  code: number
  message?: string
  url: string
  provider?: string
}

interface CachedValue<T> {
  value: T
  expires: number
}

interface QqSong {
  songmid: string
  songname: string
  singer: string
  albummid: string
}

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const DEFAULT_TIMEOUT_MS = 7000
const LYRIC_TTL_MS = 6 * 3600 * 1000
const PIC_TTL_MS = 24 * 3600 * 1000
const MAX_CACHE_ENTRIES = 500

const cache = new Map<string, CachedValue<unknown>>()

function cacheGet<T>(key: string): T | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (hit.expires <= Date.now()) {
    cache.delete(key)
    return null
  }
  return hit.value as T
}

function cacheSet(key: string, value: unknown, ttlMs: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { value, expires: Date.now() + ttlMs })
}

async function fetchText(url: string, headers: Record<string, string> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, ...headers },
      signal: controller.signal,
    })
    if (!response.ok) return null
    return await response.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJson<T>(url: string, headers: Record<string, string> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T | null> {
  const text = await fetchText(url, headers, timeoutMs)
  if (!text) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function musicRecord(info: MusicInfo | null | undefined): Record<string, unknown> {
  if (!info || typeof info !== 'object') return {}
  const nested = info.musicInfo
  return nested && typeof nested === 'object' ? nested as Record<string, unknown> : info as Record<string, unknown>
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function idOf(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = textOf(record[key])
    if (value) return value
  }
  return ''
}

function songNameOf(record: Record<string, unknown>): string {
  return textOf(record.name) || textOf(record.songName) || textOf(record.title)
}

function singerOf(record: Record<string, unknown>): string {
  const raw = record.singer ?? record.artist ?? record.artists
  if (Array.isArray(raw)) {
    return raw.map(item => textOf(item) || textOf((item as Record<string, unknown> | null)?.name)).filter(Boolean).join(' ')
  }
  return textOf(raw)
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[\s\-_()（）[\]【】·.,，。'"!！?？]/g, '')
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
}

function formatLrcTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  const whole = Math.floor(rest)
  const hundredths = Math.min(99, Math.round((rest - whole) * 100))
  return `[${String(minutes).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}]`
}

function lyricPayload(lyric: string, tlyric?: string | null, provider?: string): LyricResult {
  return {
    code: 0,
    lyric: lyric.trim(),
    tlyric: tlyric?.trim() || null,
    rlyric: null,
    lxlyric: null,
    provider,
  }
}

function hasLrcTimeline(lyric: string): boolean {
  return /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(lyric)
}

async function neteaseLyric(id: string): Promise<LyricResult | null> {
  if (!id) return null
  const data = await fetchJson<{ lrc?: { lyric?: string }, tlyric?: { lyric?: string } }>(
    `https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`,
  )
  if (!data) return null
  const lyric = textOf(data.lrc?.lyric)
  if (!lyric) return null
  return lyricPayload(lyric, textOf(data.tlyric?.lyric), 'netease')
}

async function neteaseSongPic(id: string): Promise<string | null> {
  if (!id) return null
  const data = await fetchJson<{ songs?: Array<{ album?: { picUrl?: string } }> }>(
    `https://music.163.com/api/song/detail?ids=%5B${encodeURIComponent(id)}%5D`,
  )
  const pic = textOf(data?.songs?.[0]?.album?.picUrl)
  return /^https?:\/\//i.test(pic) ? pic : null
}

async function qqLyric(songmid: string): Promise<LyricResult | null> {
  if (!songmid) return null
  const data = await fetchJson<{ lyric?: string, trans?: string }>(
    `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1`,
    { Referer: 'https://y.qq.com/', 'User-Agent': USER_AGENT },
  )
  if (!data) return null
  const lyric = decodeEntities(textOf(data.lyric))
  if (!lyric) return null
  return lyricPayload(lyric, decodeEntities(textOf(data.trans)), 'qqmusic')
}

async function qqSearch(record: Record<string, unknown>): Promise<QqSong | null> {
  const name = songNameOf(record)
  const singer = singerOf(record)
  const keyword = [name, singer].filter(Boolean).join(' ').trim()
  if (!keyword) return null
  const data = await fetchJson<{ data?: { song?: { list?: Array<Record<string, unknown>> } } }>(
    `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keyword)}&format=json&n=5&p=1`,
    { Referer: 'https://y.qq.com/', 'User-Agent': USER_AGENT },
  )
  const list = data?.data?.song?.list ?? []
  const wantedName = normalizeText(name)
  const wantedSinger = normalizeText(singer)
  let best: QqSong | null = null
  let bestScore = -1
  for (const item of list) {
    const songmid = textOf(item.songmid)
    if (!songmid) continue
    const songname = textOf(item.songname)
    const singerRaw = Array.isArray(item.singer) ? item.singer[0] : null
    const singerName = typeof singerRaw === 'string'
      ? singerRaw
      : textOf((singerRaw as Record<string, unknown> | null)?.name)
    let score = 0
    if (wantedName && normalizeText(songname) === wantedName) score += 4
    else if (wantedName && normalizeText(songname).includes(wantedName)) score += 2
    else if (wantedName && wantedName.includes(normalizeText(songname))) score += 1
    if (wantedSinger && normalizeText(singerName) === wantedSinger) score += 3
    else if (wantedSinger && normalizeText(singerName).includes(wantedSinger)) score += 2
    else if (wantedSinger && wantedSinger.includes(normalizeText(singerName))) score += 1
    if (score > bestScore) {
      bestScore = score
      best = { songmid, songname, singer: singerName, albummid: textOf(item.albummid) }
    }
  }
  return best
}

async function kuwoLyric(id: string): Promise<LyricResult | null> {
  if (!id) return null
  const headers = {
    Referer: 'https://m.kuwo.cn/',
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  }
  // 酷我接口在不同出口/协议下会返回 status=301 的空结果，换协议带 httpsStatus 重试。
  const urls = [
    `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}&httpsStatus=1`,
    `http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}`,
    `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}`,
  ]
  let lines: Array<{ lineLyric?: string, time?: string }> = []
  for (const url of urls) {
    const data = await fetchJson<{ data?: { lrclist?: Array<{ lineLyric?: string, time?: string }> } }>(url, headers)
    lines = data?.data?.lrclist ?? []
    if (lines.length) break
  }
  if (!lines.length) return null
  const lyric = lines
    .map(line => `${formatLrcTime(Number(textOf(line.time)))}${textOf(line.lineLyric)}`)
    .join('\n')
  return lyric.trim() ? lyricPayload(lyric, null, 'kuwo') : null
}

async function kugouLyric(hash: string): Promise<LyricResult | null> {
  if (!hash) return null
  const search = await fetchJson<{ candidates?: Array<{ id?: string, accesskey?: string }> }>(
    `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=${encodeURIComponent(hash)}&album_audio_id=`,
  )
  const candidate = search?.candidates?.find(item => textOf(item.id) && textOf(item.accesskey))
  if (!candidate) return null
  const download = await fetchJson<{ content?: string }>(
    `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(textOf(candidate.id))}&accesskey=${encodeURIComponent(textOf(candidate.accesskey))}&fmt=lrc&charset=utf8`,
  )
  const content = textOf(download?.content)
  if (!content) return null
  try {
    const lyric = Buffer.from(content, 'base64').toString('utf8')
    return lyric.trim() ? lyricPayload(lyric, null, 'kugou') : null
  } catch {
    return null
  }
}

interface MiguResource {
  songId?: string
  songName?: string
  singer?: string
  lrcUrl?: string
  albumImgs?: Array<{ img?: string }>
}

async function miguResource(id: string): Promise<MiguResource | null> {
  if (!id) return null
  const data = await fetchJson<{ resource?: MiguResource[] }>(
    `https://app.u.nf.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceId=${encodeURIComponent(id)}&resourceType=2`,
    { 'User-Agent': 'Android_migu' },
  )
  return data?.resource?.[0] ?? null
}

async function miguSearch(record: Record<string, unknown>): Promise<MiguResource | null> {
  const name = songNameOf(record)
  const singer = singerOf(record)
  const keyword = [name, singer].filter(Boolean).join(' ').trim()
  if (!keyword) return null
  const switchValue = encodeURIComponent('{"song":1,"album":0,"singer":0,"tag":0,"mv":0,"playlist":0,"dj":0,"music":1}')
  const data = await fetchJson<{ songResultData?: { result?: Array<Record<string, unknown>> } }>(
    `https://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(keyword)}&pageNo=1&pageSize=5&isCopyright=1&sort=1&searchSwitch=${switchValue}`,
  )
  const list = data?.songResultData?.result ?? []
  const wantedName = normalizeText(name)
  const wantedSinger = normalizeText(singer)
  let bestId = ''
  let bestScore = -1
  for (const item of list) {
    const songId = textOf(item.songId) || textOf(item.id) || textOf(item.contentId)
    if (!songId) continue
    const itemName = textOf(item.name)
    const singers = Array.isArray(item.singers) ? item.singers as Array<Record<string, unknown>> : []
    const itemSinger = singers.map(s => textOf(s.name)).join(' ')
    let score = 0
    if (wantedName && normalizeText(itemName) === wantedName) score += 4
    else if (wantedName && normalizeText(itemName).includes(wantedName)) score += 2
    if (wantedSinger && normalizeText(itemSinger).includes(wantedSinger)) score += 3
    if (score > bestScore) {
      bestScore = score
      bestId = songId
    }
  }
  return bestId ? miguResource(bestId) : null
}

async function miguLyric(record: Record<string, unknown>): Promise<LyricResult | null> {
  const id = idOf(record, ['songmid', 'songId', 'id', 'contentId'])
  let resource = await miguResource(id)
  if (!resource) resource = await miguSearch(record)
  const lrcUrl = textOf(resource?.lrcUrl)
  if (!lrcUrl) return null
  const lyric = await fetchText(lrcUrl)
  if (!lyric?.trim()) return null
  return lyricPayload(lyric, null, 'migu')
}

async function miguPic(record: Record<string, unknown>): Promise<string | null> {
  const id = idOf(record, ['songmid', 'songId', 'id', 'contentId'])
  let resource = await miguResource(id)
  if (!resource) resource = await miguSearch(record)
  const pic = textOf(resource?.albumImgs?.[0]?.img)
  return /^https?:\/\//i.test(pic) ? pic : null
}

function normalizePicUrl(raw: unknown, source: Platform): string | null {
  let value = textOf(raw)
  if (!value) return null
  if (value.startsWith('//')) value = `https:${value}`
  if (value.startsWith('/') && source === 'mg') value = `https://d.musicapp.migu.cn${value}`
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    if (source === 'wy' && url.searchParams.has('param')) {
      url.searchParams.set('param', '500y500')
      return url.toString()
    }
    if (source === 'tx') return value.replace(/T002R\d+x\d+M000/, 'T002R500x500M000')
  } catch {}
  return value
}

async function platformLyric(source: Platform, record: Record<string, unknown>): Promise<LyricResult | null> {
  switch (source) {
    case 'wy':
      return neteaseLyric(idOf(record, ['songmid', 'songId', 'id']))
    case 'tx':
      return qqLyric(idOf(record, ['songmid', 'songId', 'id']))
    case 'kw':
      return kuwoLyric(idOf(record, ['songmid', 'songId', 'id', 'rid', 'musicId']))
    case 'kg':
      return kugouLyric(idOf(record, ['hash', 'songmid', 'songId', 'id']))
    case 'mg':
      return miguLyric(record)
    default:
      return null
  }
}

async function platformPic(source: Platform, record: Record<string, unknown>): Promise<string | null> {
  switch (source) {
    case 'wy':
      return neteaseSongPic(idOf(record, ['songmid', 'songId', 'id']))
    case 'mg':
      return miguPic(record)
    default:
      return null
  }
}

export async function resolveLyric({ source, info }: { source: Platform, info: MusicInfo }): Promise<LyricResult> {
  const record = musicRecord(info)
  const id = idOf(record, ['songmid', 'songId', 'id', 'hash', 'rid', 'copyrightId', 'musicId'])
  const key = `lyric:${source}:${id}:${songNameOf(record)}:${singerOf(record)}`
  const cached = cacheGet<LyricResult>(key)
  if (cached) return cached

  let result = await platformLyric(source, record)
  if (!result || !hasLrcTimeline(result.lyric)) {
    const match = await qqSearch(record)
    const fallback = match?.songmid ? await qqLyric(match.songmid) : null
    if (fallback && (!result || hasLrcTimeline(fallback.lyric))) result = fallback
  }
  const value = result ?? { code: 0, lyric: '', tlyric: null, rlyric: null, lxlyric: null, provider: 'none' }
  cacheSet(key, value, LYRIC_TTL_MS)
  return value
}

export async function resolvePic({ source, info }: { source: Platform, info: MusicInfo }): Promise<PicResult> {
  const record = musicRecord(info)
  const id = idOf(record, ['songmid', 'songId', 'id', 'hash', 'rid', 'copyrightId', 'musicId'])
  const key = `pic:${source}:${id}:${songNameOf(record)}:${singerOf(record)}`
  const cached = cacheGet<PicResult>(key)
  if (cached) return cached

  let url = normalizePicUrl(record.img, source) || normalizePicUrl(record.pic, source) || normalizePicUrl(record.cover, source)
  if (!url) url = await platformPic(source, record)
  if (!url) {
    const match = await qqSearch(record)
    if (match?.albummid) url = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${match.albummid}.jpg`
  }

  const value: PicResult = { code: 0, url: url ?? '', provider: url ? 'metadata' : 'none' }
  cacheSet(key, value, PIC_TTL_MS)
  return value
}
