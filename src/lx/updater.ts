import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import yauzl from 'yauzl'
import iconv from 'iconv-lite'
import { config, paths, DEFAULT_GITHUB_API_URL, normalizeGithubApiUrl } from '../config/index.js'
import { readState, updateState, appendUpdate, readRuntimeConfig, hasRecentStatus, initialize } from '../store/index.js'
import { inspectScript } from './runtime.js'
import type { ScriptMeta } from './runtime.js'
import { persistentScriptName } from './script-name.js'
import { invalidateCache } from '../gateway/resolver.js'
import { invalidateScriptCache } from '../gateway/script-cache.js'
import type { GitHubAsset, GitHubRelease, Platform, SourceEntry, SourcePlatformInfo, UpdateRecord } from '../types.js'

interface ZipEntry {
  fileNameRaw: Buffer
  generalPurposeBitFlag: number
}

interface ZipFile {
  on(event: 'entry', listener: (entry: ZipEntry) => void): unknown
  once(event: 'end', listener: () => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  openReadStream(entry: ZipEntry, callback: (error: Error | null, stream: Readable) => void): void
  readEntry(): void
  close(): void
}

interface PendingScript {
  key: string
  fileName: string
  category: string
  code: string
}

let syncing: Promise<UpdateRecord> | null = null
let timer: NodeJS.Timeout | null = null
let lastSync: string | null = null
let lastCheck: string | null = null
let nextSyncAt: string | null = null

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)

const keyOf = (item: Pick<SourceEntry, 'category' | 'fileName' | 'name'>): string => `${item.category ?? ''}/${item.fileName ?? ''}/${item.name ?? ''}`

const MUSIC_SCRIPT_MANIFEST = '.manifest.json'

async function persistScriptsToMusicDir(items: Array<{ item: SourceEntry; code: string }>): Promise<void> {
  await fsp.mkdir(paths.musicScript, { recursive: true })
  const manifestPath = path.join(paths.musicScript, MUSIC_SCRIPT_MANIFEST)
  let previous: string[] = []
  try {
    const parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as unknown
    if (Array.isArray(parsed)) previous = parsed.filter((value): value is string => typeof value === 'string')
  } catch {}

  const written: string[] = []
  const failures: string[] = []
  await Promise.all(items.map(async ({ item, code }) => {
    const fileName = persistentScriptName(item)
    try {
      await fsp.writeFile(path.join(paths.musicScript, fileName), code, { mode: 0o600 })
      written.push(fileName)
    } catch (error) {
      failures.push(`${fileName}: ${errorMessage(error)}`)
    }
  }))
  if (failures.length) {
    console.warn(`[updater] ${failures.length} 个脚本写入 musicScript 失败:\n${failures.join('\n')}`)
  }

  // 只清理上一次由本程序写入、本次已下架的文件，用户手动放入的脚本不会被删除。
  const keep = new Set(written)
  await Promise.allSettled(previous
    .filter(fileName => !keep.has(fileName))
    .map(fileName => fsp.rm(path.join(paths.musicScript, fileName), { force: true })))

  await fsp.writeFile(manifestPath, JSON.stringify([...keep].sort(), null, 2), { mode: 0o600 }).catch(() => {})
}

export function decodeZipName(rawName: Buffer | string, utf8: boolean): string {
  if (utf8) return String(rawName)
  const buffer = Buffer.isBuffer(rawName) ? rawName : Buffer.from(rawName, 'binary')
  for (const encoding of ['utf8', 'gb18030', 'gbk']) {
    try {
      const decoded = iconv.decode(buffer, encoding)
      if (!decoded.includes('\ufffd')) return decoded
    } catch {}
  }
  return iconv.decode(buffer, 'gb18030')
}

function openZip(file: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false, decodeStrings: false, strictFileNames: false }, (error, zip) => {
      if (error) return reject(error)
      if (!zip) return reject(new Error('无法打开压缩包'))
      resolve(zip as unknown as ZipFile)
    })
  })
}

function readEntry(zip: ZipFile, entry: ZipEntry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) return reject(error)
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('end', () => resolve(Buffer.concat(chunks)))
      stream.on('error', reject)
    })
  })
}

async function mapLimit<T, R>(items: T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workerCount = Math.max(1, Math.min(Math.trunc(limit), items.length))
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await task(items[index], index)
    }
  }))
  return results
}

async function download(url: string, destination: string): Promise<void> {
  const headerController = new AbortController()
  const headerTimer = setTimeout(() => headerController.abort(), 15000)
  let response: Response
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': 'lxgateway/1.0', Accept: 'application/octet-stream' },
      signal: AbortSignal.any([headerController.signal, AbortSignal.timeout(120000)]),
    })
  } catch (error) {
    if (headerController.signal.aborted) throw new Error('连接超时（15 秒未响应）')
    throw error
  } finally {
    clearTimeout(headerTimer)
  }
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
  if (!response.body) throw new Error('下载响应没有内容')
  const expectedLength = Number(response.headers.get('content-length') ?? NaN)
  const file = await fsp.open(destination, 'w')
  try {
    await pipeline(response.body, file.createWriteStream())
  } finally {
    await file.close()
  }
  const stat = await fsp.stat(destination)
  if (stat.size === 0) throw new Error('下载文件为空')
  if (Number.isFinite(expectedLength) && expectedLength > 0 && stat.size !== expectedLength) {
    throw new Error(`下载不完整：期望 ${expectedLength} 字节，实际 ${stat.size} 字节`)
  }
  const signature = await fsp.open(destination, 'r').then(async handle => {
    try {
      const buffer = Buffer.alloc(4)
      await handle.read(buffer, 0, 4, 0)
      return buffer.toString('latin1')
    } finally {
      await handle.close()
    }
  })
  if (signature !== 'PK\u0003\u0004' && signature !== 'PK\u0005\u0006') {
    throw new Error('下载内容不是有效 zip 压缩包')
  }
}

function applyProxyTemplate(template: string, url: string, encode = false): string {
  const value = String(template ?? '').trim()
  if (!value) return url
  const target = encode ? encodeURIComponent(url) : url
  return value.includes('{url}') ? value.replaceAll('{url}', target) : `${value.replace(/\/$/, '')}/${target}`
}

// 下载失败时轮询所有代理：直连 + 用户配置的代理列表（一行一个）
async function downloadWithFailover(originalUrl: string, destination: string): Promise<{ url: string; label: string }> {
  const candidates: Array<{ template: string; encode: boolean }> = [{ template: '', encode: false }]
  const runtimeConfig = await readRuntimeConfig()
  const configured = String(runtimeConfig.downloadProxyTemplate ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => Boolean(line) && !line.startsWith('#'))
  for (const template of configured) {
    // 某些代理只接受原始 URL（如 gh-proxy.com），另一些两种都接受。
    // 先尝试原始 URL，失败后再尝试编码版本，避免固定编码导致全部代理 404。
    candidates.push({ template, encode: false }, { template, encode: true })
  }

  const errors: string[] = []
  const tried = new Set<string>()
  for (const { template, encode } of candidates) {
    const url = applyProxyTemplate(template, originalUrl, encode)
    if (tried.has(url)) continue
    tried.add(url)
    const label = `${template || '直连'}${encode ? '（URL 编码）' : ''}`
    try {
      await download(url, destination)
      if (template) console.log(`[updater] 下载成功（${label}）`)
      return { url, label }
    } catch (error) {
      const message = `${label}: ${errorMessage(error)}`
      errors.push(message)
      console.warn(`[updater] ${message}`)
      await fsp.rm(destination, { force: true }).catch(() => {})
    }
  }
  throw new Error(`所有下载方式均失败\n${errors.join('\n')}`)
}

async function fetchLatestRelease(): Promise<{ release: GitHubRelease; asset: GitHubAsset }> {
  const runtimeConfig = await readRuntimeConfig()
  const apiUrl = normalizeGithubApiUrl(runtimeConfig.githubApiUrl || DEFAULT_GITHUB_API_URL)
  const headers: Record<string, string> = {
    'User-Agent': 'lxgateway/1.0',
    Accept: 'application/vnd.github+json',
  }
  const githubToken = String(runtimeConfig.githubToken ?? '').trim()
  if (githubToken) headers.Authorization = `Bearer ${githubToken}`
  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(30000),
  })
  if (response.status === 403 && (!githubToken || response.headers.get('x-ratelimit-remaining') === '0')) {
    throw new Error('GitHub API 失败：HTTP 403（出口 IP 触发限流，请在后台「运行配置」填写 GitHub Token 提升配额）')
  }
  if (!response.ok) throw new Error(`GitHub API 失败：HTTP ${response.status}`)
  const release = await response.json() as GitHubRelease
  const asset = release.assets?.find(item => /\.zip$/i.test(item.name))
  if (!asset) throw new Error('最新 release 没有 zip 附件')
  return { release, asset }
}

async function extractScripts(zipPath: string, tag: string): Promise<SourceEntry[]> {
  const target = path.join(paths.scripts, tag)
  const staging = `${target}.staging-${process.pid}`
  await fsp.mkdir(staging, { recursive: true })
  let zip: ZipFile | undefined
  const pending: PendingScript[] = []
  try {
    zip = await openZip(zipPath)
    await new Promise<void>((resolve, reject) => {
      zip?.on('entry', async (entry: ZipEntry) => {
        let next = false
        try {
          const name = decodeZipName(entry.fileNameRaw, (entry.generalPurposeBitFlag & 0x800) !== 0).replace(/\\/g, '/')
          if (name.endsWith('/') || !/\.js$/i.test(name)) {
            next = true
            return
          }
          const parts = name.split('/').filter(Boolean)
          const category = parts.length > 2 ? parts[parts.length - 2] : (parts.length > 1 ? '根目录' : '根目录')
          const fileName = parts[parts.length - 1]
          if (!zip) return
          const buffer = await readEntry(zip, entry)
          const utf8Code = buffer.toString('utf8')
          const code = utf8Code.includes('\ufffd') ? iconv.decode(buffer, 'gb18030') : utf8Code
          const key = `${crypto.createHash('sha256').update(name).digest('hex').slice(0, 12)}.js`
          await fsp.writeFile(path.join(staging, key), code)
          pending.push({ key, fileName, category, code })
          next = true
        } catch (error) {
          reject(error)
        } finally {
          // 只有成功处理或明确跳过时才继续读下一个 entry，避免错误状态里继续消费压缩包。
          if (next) zip?.readEntry()
        }
      })
      zip?.once('end', () => resolve())
      zip?.once('error', reject)
      zip?.readEntry()
    })

    // 脚本解析可能触发远程初始化，串行执行会让 20+ 个脚本的同步耗时非常长。
    // 文件已经先落盘，这里用有限并发补全元数据；单个脚本失败只停用该脚本，不阻断同步。
    const entries = await mapLimit(pending, 4, async (item): Promise<SourceEntry> => {
      const md5 = crypto.createHash('md5').update(item.code).digest('hex')
      let meta: ScriptMeta = { name: item.fileName.replace(/\.js$/i, ''), version: '', author: '', description: '', homepage: '' }
      let platforms: Partial<Record<Platform, SourcePlatformInfo>> = {}
      try {
        const inspected = await inspectScript(item.code, { ...meta, file: item.fileName }, { waitTimeoutMs: config.initTimeoutMs })
        meta = {
          name: inspected.name ?? meta.name,
          version: inspected.version ?? meta.version,
          author: inspected.author ?? meta.author,
          description: inspected.description ?? meta.description,
          homepage: inspected.homepage ?? meta.homepage,
        }
        platforms = inspected.platforms
      } catch {}
      return {
        key: item.key,
        fileName: item.fileName,
        category: item.category,
        md5,
        type: 'auto' as const,
        name: String(meta.name ?? item.fileName).slice(0, 120),
        version: String(meta.version ?? '').slice(0, 60),
        author: String(meta.author ?? '').slice(0, 120),
        description: String(meta.description ?? '').slice(0, 300),
        homepage: String(meta.homepage ?? '').slice(0, 300),
        platforms,
        // 初始化失败或没有声明任何平台的脚本无法参与解析，默认停用但保留在列表中。
        enabled: Object.keys(platforms).length > 0,
        addedAt: new Date().toISOString(),
      }
    })
    await fsp.mkdir(target, { recursive: true })
    const oldBackup = `${target}.old-${Date.now()}`
    try { await fsp.rename(target, oldBackup) } catch {}
    await fsp.rename(staging, target)
    await fsp.rm(oldBackup, { recursive: true, force: true }).catch(() => {})
    // 另存一份到持久化目录，release 快照被清理后仍可继续使用这些脚本。
    await persistScriptsToMusicDir(entries.flatMap((item, index) =>
      pending[index] ? [{ item, code: pending[index].code }] : [],
    ))
    return entries
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  } finally {
    zip?.close()
  }
}

function mergeSources(previous: SourceEntry[], incoming: SourceEntry[]): { merged: SourceEntry[]; removed: string[]; added: string[] } {
  // 自定义音源必须保留，自动任务不会删除；通过 type=custom 或 category=自定义 识别
  const customSources = previous.filter(item => item.type === 'custom' || item.category === '自定义')
  const previousByKey = new Map(previous.filter(item => item.type !== 'custom' && item.category !== '自定义').map(item => [keyOf(item), item]))
  const merged: SourceEntry[] = [
    ...incoming.map(item => {
    const old = previousByKey.get(keyOf(item))
      const usable = Object.keys(item.platforms ?? {}).length > 0
    return {
      ...item,
      type: 'auto' as const,
        enabled: usable ? (old?.enabled ?? true) : false,
    }
    }),
    ...customSources,
  ]
  const incomingKeys = new Set(merged.map(keyOf))
  // 只统计自动音源的移除，自定义音源永不标记为 removed
  const removed = previous
    .filter(item => item.type !== 'custom' && item.category !== '自定义')
    .filter(item => !incomingKeys.has(keyOf(item)))
    .map(keyOf)
  const added = merged
    .filter(item => item.type !== 'custom' && item.category !== '自定义')
    .filter(item => !previousByKey.has(keyOf(item)))
    .map(keyOf)
  return { merged, removed, added }
}

async function cleanupScriptSnapshots(currentTag: string, previousTag?: string | null): Promise<void> {
  // 只保留当前版本和上一个版本，避免 data/scripts 无限增长；自定义音源在 data/custom，不受影响。
  const keep = new Set([currentTag, previousTag].filter((value): value is string => Boolean(value)))
  let entries
  try {
    entries = await fsp.readdir(paths.scripts, { withFileTypes: true })
  } catch {
    return
  }
  await Promise.allSettled(entries
    .filter(entry => entry.isDirectory() && !keep.has(entry.name))
    .map(entry => fsp.rm(path.join(paths.scripts, entry.name), { recursive: true, force: true })))
}

export type SyncTrigger = 'auto' | 'manual' | 'startup'

export async function syncRelease({ force = false, trigger = 'auto' }: { force?: boolean; trigger?: SyncTrigger } = {}): Promise<UpdateRecord> {
  if (syncing) return syncing
  syncing = (async () => {
    const started = Date.now()
    const record: UpdateRecord = { time: new Date().toISOString(), action: 'sync', trigger, status: 'pending' }
    let tempDir: string | null = null
    try {
      const state = await readState()
      const previousTag = state.release?.tag ?? null
      const { release, asset } = await fetchLatestRelease()
      lastCheck = new Date().toISOString()
      if (!force && state.release?.tag === release.tag_name) {
        await updateState(draft => {
          draft.release = {
            ...(draft.release ?? {}),
            tag: draft.release?.tag ?? release.tag_name,
            checkedAt: lastCheck,
          }
        })
        record.status = 'skipped'
        record.release = release.tag_name
        record.message = '已经是最新版本'
        const runtimeConfig = await readRuntimeConfig()
        const throttleMs = Math.max(60, runtimeConfig.syncIntervalHours) * 3600000
        const since = new Date(Date.now() - throttleMs).toISOString()
        if (!hasRecentStatus('skipped', release.tag_name, since)) appendUpdate(record)
        return record
      }
      tempDir = path.join(paths.scripts, `.tmp-${release.tag_name}`)
      await fsp.mkdir(tempDir, { recursive: true })
      const zipPath = path.join(tempDir, asset.name)
      const downloadResult = await downloadWithFailover(asset.browser_download_url, zipPath)
      record.downloadProxy = downloadResult.label
      const digest = crypto.createHash('sha256').update(await fsp.readFile(zipPath)).digest('hex')
      if (asset.digest && asset.digest.toLowerCase() !== `sha256:${digest}`) {
        throw new Error('release 压缩包 SHA256 校验失败')
      }
      const incoming = await extractScripts(zipPath, release.tag_name)
      const { merged, removed, added } = mergeSources(state.sources, incoming)
      await updateState(draft => {
        draft.release = {
          tag: release.tag_name,
          name: release.name,
          url: release.html_url,
          body: String(release.body ?? '').slice(0, 4000),
          publishedAt: release.published_at,
          checkedAt: lastCheck,
          syncedAt: new Date().toISOString(),
        }
        draft.sources = merged
        for (const key of removed) delete draft.health[key]
      })
      invalidateCache()
      invalidateScriptCache()
      await cleanupScriptSnapshots(release.tag_name, previousTag)
      record.status = 'success'
      record.release = release.tag_name
      record.added = added.length
      record.removed = removed.length
      record.total = merged.length
      record.durationMs = Date.now() - started
      appendUpdate(record)
      lastSync = new Date().toISOString()
      return record
    } catch (error) {
      lastCheck = new Date().toISOString()
      try {
        await updateState(draft => {
          draft.release = { ...(draft.release ?? {}), checkedAt: lastCheck }
        })
      } catch {}
      record.status = 'failed'
      record.error = String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1000)
      record.durationMs = Date.now() - started
      appendUpdate(record)
      throw error
    } finally {
      if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
      syncing = null
      rescheduleSync().catch(() => {})
    }
  })()
  return syncing
}

export async function runSyncOnce(): Promise<UpdateRecord> {
  await initialize()
  const record = await syncRelease({ force: true, trigger: 'manual' })
  console.log(JSON.stringify(record, null, 2))
  return record
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href && process.argv.includes('--once')) {
  runSyncOnce().then(() => process.exit(0)).catch(error => {
    console.error('[updater] 同步失败:', error)
    process.exit(1)
  })
}

export async function rescheduleSync(): Promise<void> {
  const current = await readRuntimeConfig()
  nextSyncAt = new Date(Date.now() + current.syncIntervalHours * 3600000).toISOString()
}

export function startScheduler(): () => void {
  if (timer) clearInterval(timer)
  rescheduleSync()
    .then(() => readRuntimeConfig())
    .then(current => {
      if (!current.syncOnStart) return null
      return syncRelease({ trigger: 'startup' })
    })
    .catch(error => console.error('[updater] 初始同步失败:', errorMessage(error)))
  timer = setInterval(async () => {
    if (syncing) return
    if (nextSyncAt && Date.now() < Date.parse(nextSyncAt)) return
    try {
      await syncRelease({ trigger: 'auto' })
      await rescheduleSync()
    } catch (error) {
      console.error('[updater] 定时同步失败:', errorMessage(error))
    }
  }, 15000)
  timer.unref?.()
  return () => {
    if (timer) clearInterval(timer)
  }
}

export const getSyncStatus = (): { syncing: boolean; lastSync: string | null; lastCheck: string | null; nextSync: string | null; nextSyncAt: string | null } => ({
  syncing: Boolean(syncing),
  lastSync,
  lastCheck,
  nextSync: nextSyncAt,
  nextSyncAt,
})
