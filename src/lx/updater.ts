import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import yauzl from 'yauzl'
import iconv from 'iconv-lite'
import { config, paths, DEFAULT_GITHUB_API_URL, normalizeGithubApiUrl } from '../config/index.js'
import { readState, updateState, appendUpdate, readRuntimeConfig } from '../store/index.js'
import { inspectScript } from './runtime.js'
import type { ScriptMeta } from './runtime.js'
import { invalidateCache } from '../gateway/resolver.js'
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

let syncing: Promise<UpdateRecord> | null = null
let timer: NodeJS.Timeout | null = null
let lastSync: string | null = null
let lastCheck: string | null = null
let nextSyncAt: string | null = null

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)

const keyOf = (item: Pick<SourceEntry, 'category' | 'fileName' | 'name'>): string => `${item.category ?? ''}/${item.fileName ?? ''}/${item.name ?? ''}`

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
  const file = await fsp.open(destination, 'w')
  try {
    await pipeline(response.body, file.createWriteStream())
  } finally {
    await file.close()
  }
}

function applyProxyTemplate(template: string, url: string): string {
  const value = String(template ?? '').trim()
  if (!value) return url
  return value.includes('{url}') ? value.replaceAll('{url}', encodeURIComponent(url)) : `${value.replace(/\/$/, '')}/${url}`
}

// 下载失败时轮询所有代理：直连 + 用户配置的代理列表（一行一个）
async function downloadWithFailover(originalUrl: string, destination: string): Promise<{ url: string; label: string }> {
  const templates = ['']
  const runtimeConfig = await readRuntimeConfig()
  const configured = String(runtimeConfig.downloadProxyTemplate ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => Boolean(line) && !line.startsWith('#'))
  for (const template of configured) {
    if (!templates.includes(template)) templates.push(template)
  }

  const errors: string[] = []
  for (const template of templates) {
    const url = applyProxyTemplate(template, originalUrl)
    const label = template || '直连'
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
  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/releases/latest`, {
    headers: { 'User-Agent': 'lxgateway/1.0', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30000),
  })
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
  const entries: SourceEntry[] = []
  try {
    zip = await openZip(zipPath)
    await new Promise<void>((resolve, reject) => {
      zip?.on('entry', async (entry: ZipEntry) => {
        try {
          const name = decodeZipName(entry.fileNameRaw, (entry.generalPurposeBitFlag & 0x800) !== 0).replace(/\\/g, '/')
          if (name.endsWith('/') || !/\.js$/i.test(name)) return zip?.readEntry()
          const parts = name.split('/').filter(Boolean)
          const category = parts.length > 2 ? parts[parts.length - 2] : (parts.length > 1 ? '根目录' : '根目录')
          const fileName = parts[parts.length - 1]
          if (!zip) return
          const buffer = await readEntry(zip, entry)
          const code = buffer.toString('utf8')
          let meta: ScriptMeta = { name: fileName.replace(/\.js$/i, ''), version: '', author: '', description: '', homepage: '' }
          let platforms: Partial<Record<Platform, SourcePlatformInfo>> = {}
          try {
            const inspected = await inspectScript(code, { ...meta, file: fileName }, { waitTimeoutMs: 1500 })
            meta = {
              name: inspected.name ?? meta.name,
              version: inspected.version ?? meta.version,
              author: inspected.author ?? meta.author,
              description: inspected.description ?? meta.description,
              homepage: inspected.homepage ?? meta.homepage,
            }
            platforms = inspected.platforms
          } catch {}
          const key = `${crypto.createHash('sha256').update(name).digest('hex').slice(0, 12)}.js`
          await fsp.writeFile(path.join(staging, key), code)
          const md5 = crypto.createHash('md5').update(code).digest('hex')
          zip.readEntry()
          entries.push({
            key, fileName, category,
            md5,
            type: 'auto' as const,
            name: String(meta.name ?? fileName).slice(0, 120),
            version: String(meta.version ?? '').slice(0, 60),
            author: String(meta.author ?? '').slice(0, 120),
            description: String(meta.description ?? '').slice(0, 300),
            homepage: String(meta.homepage ?? '').slice(0, 300),
            platforms,
            enabled: true,
            addedAt: new Date().toISOString(),
          })
        } catch (error) {
          reject(error)
        }
      })
      zip?.once('end', () => resolve())
      zip?.once('error', reject)
      zip?.readEntry()
    })
    await fsp.mkdir(target, { recursive: true })
    const oldBackup = `${target}.old-${Date.now()}`
    try { await fsp.rename(target, oldBackup) } catch {}
    await fsp.rename(staging, target)
    await fsp.rm(oldBackup, { recursive: true, force: true }).catch(() => {})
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
    return {
      ...item,
      type: 'auto' as const,
      enabled: old?.enabled ?? true,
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

export async function syncRelease({ force = false }: { force?: boolean } = {}): Promise<UpdateRecord> {
  if (syncing) return syncing
  syncing = (async () => {
    const started = Date.now()
    const record: UpdateRecord = { time: new Date().toISOString(), action: 'sync', status: 'pending' }
    let tempDir: string | null = null
    try {
      const state = await readState()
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
        appendUpdate(record)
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
      })
      invalidateCache()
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
    }
  })()
  return syncing
}

export async function runSyncOnce(): Promise<UpdateRecord> {
  await fsp.mkdir(config.dataDir, { recursive: true })
  await fsp.mkdir(paths.scripts, { recursive: true })
  await fsp.mkdir(paths.custom, { recursive: true })
  const record = await syncRelease({ force: true })
  console.log(JSON.stringify(record, null, 2))
  return record
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href && process.argv.includes('--once')) {
  runSyncOnce().then(() => process.exit(0)).catch(error => {
    console.error('[updater] 同步失败:', error)
    process.exit(1)
  })
}

export function startScheduler(): () => void {
  if (timer) clearInterval(timer)
  const scheduleNext = async () => {
    const current = await readRuntimeConfig()
    nextSyncAt = new Date(Date.now() + current.syncIntervalHours * 3600000).toISOString()
    return current
  }
  scheduleNext()
    .then(current => {
      if (!current.syncOnStart) return null
      return syncRelease().finally(() => scheduleNext())
    })
    .catch(error => console.error('[updater] 初始同步失败:', errorMessage(error)))
  timer = setInterval(async () => {
    if (syncing) return
    if (nextSyncAt && Date.now() < Date.parse(nextSyncAt)) return
    try {
      const current = await readRuntimeConfig()
      nextSyncAt = new Date(Date.now() + current.syncIntervalHours * 3600000).toISOString()
      await syncRelease()
      nextSyncAt = new Date(Date.now() + current.syncIntervalHours * 3600000).toISOString()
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
