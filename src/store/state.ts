import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { config, paths, defaultAdminUser, defaultAdminPassword, runtimeDefaults, upgradeDownloadProxyTemplate } from '../config/index.js'
import { db, transaction, getSetting, setSetting } from './database.js'
import type {
  AdminInfo,
  AppState,
  HealthInfo,
  Platform,
  RecordEntry,
  ReleaseInfo,
  RuntimeConfig,
  SessionInfo,
  SourceEntry,
  SourcePlatformInfo,
  UpdateRecord,
} from '../types.js'

interface SourceRow {
  source_key: string
  script_key: string | null
  file_name: string
  category: string
  type: string | null
  md5: string | null
  custom_key: string | null
  name: string
  version: string
  author: string
  description: string
  homepage: string
  enabled: number
  added_at: string
}

interface SourcePlatformRow {
  source_key: string
  platform: Platform
  name: string
  actions: string
  qualitys: string
}

interface HealthRow {
  source_key: string
  platform: Platform
  failures: number
  until: string | null
  last_success: string | null
  success_count: number
  fail_count: number
  avg_ms: number
  score: number
}

interface SessionRow {
  token: string
  csrf: string
  created_at: string
  expires_at: string
}

const sourceKeyOf = (item: Pick<SourceEntry, 'category' | 'fileName' | 'name'>): string => `${item.category ?? ''}/${item.fileName ?? ''}/${item.name ?? ''}`

const defaultState = (): AppState => ({
  version: 2,
  runtime: null,
  admin: null,
  sourceToken: null,
  legacySourceRoute: false,
  release: null,
  sources: [],
  health: {},
  sessions: {},
  createdAt: new Date().toISOString(),
})

let cache: AppState | null = null
let writing: Promise<void> = Promise.resolve()

function readJsonColumn<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function defaultRuntimeSettings(): RuntimeConfig {
  return {
    syncIntervalHours: runtimeDefaults.syncIntervalHours,
    syncOnStart: runtimeDefaults.syncOnStart,
    sourceName: runtimeDefaults.sourceName,
    sourceOrigin: runtimeDefaults.sourceOrigin,
    lanOrigin: runtimeDefaults.lanOrigin,
    obfuscateSource: runtimeDefaults.obfuscateSource,
    githubApiUrl: runtimeDefaults.githubApiUrl,
    githubToken: runtimeDefaults.githubToken,
    downloadProxyTemplate: runtimeDefaults.downloadProxyTemplate,
    cacheTtlSeconds: runtimeDefaults.cacheTtlSeconds,
    verifyPlayback: runtimeDefaults.verifyPlayback,
    verifyTimeoutMs: runtimeDefaults.verifyTimeoutMs,
    mediaProxy: runtimeDefaults.mediaProxy,
    cooldownSeconds: runtimeDefaults.cooldownSeconds,
    failureThreshold: runtimeDefaults.failureThreshold,
    resolveBudgetMs: runtimeDefaults.resolveBudgetMs,
    requestTimeoutMs: runtimeDefaults.requestTimeoutMs,
    maxParallelCandidates: runtimeDefaults.maxParallelCandidates,
    hedgeDelayMs: runtimeDefaults.hedgeDelayMs,
    alwaysHighestQuality: runtimeDefaults.alwaysHighestQuality,
    healthScoreHalfLifeHours: runtimeDefaults.healthScoreHalfLifeHours,
    maxRecordAgeDays: runtimeDefaults.maxRecordAgeDays,
    maxRecordRows: runtimeDefaults.maxRecordRows,
  }
}

export async function readRuntimeConfig(): Promise<RuntimeConfig> {
  const defaults = defaultRuntimeSettings()
  const state = await readState()
  const result: RuntimeConfig = { ...defaults, ...(state.runtime ?? {}) }
  result.downloadProxyTemplate = upgradeDownloadProxyTemplate(result.downloadProxyTemplate)
  if (result.syncIntervalHours < 1) result.syncIntervalHours = runtimeDefaults.syncIntervalHours
  if (result.cacheTtlSeconds < 0) result.cacheTtlSeconds = runtimeDefaults.cacheTtlSeconds
  if (typeof result.verifyPlayback !== 'boolean') result.verifyPlayback = runtimeDefaults.verifyPlayback
  if (result.verifyTimeoutMs < 500) result.verifyTimeoutMs = runtimeDefaults.verifyTimeoutMs
  if (typeof result.mediaProxy !== 'boolean') result.mediaProxy = runtimeDefaults.mediaProxy
  if (typeof result.sourceName !== 'string' || !result.sourceName.trim()) result.sourceName = runtimeDefaults.sourceName
  else result.sourceName = result.sourceName.replace(/[\r\n\t]/g, ' ').trim().slice(0, 80)
  if (typeof result.sourceOrigin !== 'string') result.sourceOrigin = runtimeDefaults.sourceOrigin
  if (typeof result.lanOrigin !== 'string') result.lanOrigin = runtimeDefaults.lanOrigin
  if (typeof result.obfuscateSource !== 'boolean') result.obfuscateSource = runtimeDefaults.obfuscateSource
  if (!state.runtime || typeof result.githubToken !== 'string') result.githubToken = runtimeDefaults.githubToken
  if (result.cooldownSeconds < 0) result.cooldownSeconds = runtimeDefaults.cooldownSeconds
  if (result.failureThreshold < 1) result.failureThreshold = runtimeDefaults.failureThreshold
  if (result.resolveBudgetMs < 3000) result.resolveBudgetMs = runtimeDefaults.resolveBudgetMs
  if (result.requestTimeoutMs < 1000) result.requestTimeoutMs = runtimeDefaults.requestTimeoutMs
  if (result.maxParallelCandidates < 1) result.maxParallelCandidates = runtimeDefaults.maxParallelCandidates
  if (result.hedgeDelayMs < 0) result.hedgeDelayMs = runtimeDefaults.hedgeDelayMs
  if (typeof result.alwaysHighestQuality !== 'boolean') result.alwaysHighestQuality = runtimeDefaults.alwaysHighestQuality
  if (result.healthScoreHalfLifeHours < 1) result.healthScoreHalfLifeHours = runtimeDefaults.healthScoreHalfLifeHours
  if (result.maxRecordAgeDays < 1) result.maxRecordAgeDays = runtimeDefaults.maxRecordAgeDays
  if (result.maxRecordRows < 1) result.maxRecordRows = runtimeDefaults.maxRecordRows
  return result
}

export async function updateRuntimeConfig(mutator: (draft: RuntimeConfig) => void): Promise<RuntimeConfig> {
  const state = await readState()
  const next: RuntimeConfig = { ...defaultRuntimeSettings(), ...(state.runtime ?? {}) }
  mutator(next)
  await updateState(draft => {
    draft.runtime = next
  })
  return next
}

function readStateFromDatabase(): AppState {
  const connection = db()
  const state = defaultState()
  state.runtime = getSetting<RuntimeConfig>(connection, 'runtime', state.runtime) ?? state.runtime
  state.admin = getSetting<AdminInfo | null>(connection, 'admin', null)
  state.sourceToken = getSetting<string | null>(connection, 'sourceToken', null)
  state.legacySourceRoute = Boolean(getSetting<boolean>(connection, 'legacySourceRoute', false))
  state.release = getSetting<ReleaseInfo | null>(connection, 'release', null)
  state.createdAt = getSetting<string>(connection, 'createdAt', state.createdAt) ?? state.createdAt

  const platformRows = connection.prepare('SELECT * FROM source_platforms ORDER BY platform, source_key').all() as unknown as SourcePlatformRow[]
  const platformsBySource = new Map<string, Partial<Record<Platform, SourcePlatformInfo>>>()
  for (const row of platformRows) {
    const list = platformsBySource.get(row.source_key) ?? {}
    list[row.platform] = {
      name: row.name,
      type: 'music',
      actions: readJsonColumn<string[]>(row.actions, []),
      qualitys: readJsonColumn<string[]>(row.qualitys, []),
    }
    platformsBySource.set(row.source_key, list)
  }

  state.sources = (connection.prepare('SELECT * FROM sources ORDER BY name').all() as unknown as SourceRow[]).map(row => {
    const item: SourceEntry = {
      key: row.script_key || row.source_key,
      sourceKey: row.source_key,
      fileName: row.file_name,
      category: row.category,
      type: (row.type ?? (row.category === '自定义' ? 'custom' : 'auto')) as 'auto' | 'custom',
      md5: row.md5 ?? '',
      name: row.name,
      version: row.version,
      author: row.author,
      description: row.description,
      homepage: row.homepage,
      enabled: Boolean(row.enabled),
      addedAt: row.added_at,
      platforms: platformsBySource.get(row.source_key) ?? {},
    }
    if (row.custom_key) item.customKey = row.custom_key
    return item
  })

  for (const row of connection.prepare('SELECT * FROM health').all() as unknown as HealthRow[]) {
    state.health[row.source_key] ??= {}
    state.health[row.source_key][row.platform] = {
      failures: row.failures,
      until: row.until,
      lastSuccess: row.last_success,
      successCount: row.success_count ?? 0,
      failCount: row.fail_count ?? 0,
      avgMs: row.avg_ms ?? 0,
      score: row.score ?? 0,
    }
  }

  for (const row of connection.prepare('SELECT * FROM sessions').all() as unknown as SessionRow[]) {
    state.sessions[row.token] = { csrf: row.csrf, createdAt: row.created_at, expiresAt: row.expires_at }
  }
  return state
}

function writeStateToDatabaseWithConnection(connection: ReturnType<typeof db>, state: AppState): void {
    setSetting(connection, 'runtime', state.runtime ?? {})
    setSetting(connection, 'admin', state.admin ?? null)
    setSetting(connection, 'sourceToken', state.sourceToken ?? null)
    setSetting(connection, 'legacySourceRoute', Boolean(state.legacySourceRoute))
    setSetting(connection, 'release', state.release ?? null)
    setSetting(connection, 'createdAt', state.createdAt ?? new Date().toISOString())
    setSetting(connection, 'stateVersion', state.version ?? 2)

    connection.exec(`
      DELETE FROM source_platforms;
      DELETE FROM health;
      DELETE FROM sources;
      DELETE FROM sessions;
    `)

    const insertSource = connection.prepare(`
      INSERT INTO sources (
        source_key, script_key, file_name, category, type, md5, custom_key, name, version,
        author, description, homepage, enabled, added_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const insertPlatform = connection.prepare(`
      INSERT INTO source_platforms (source_key, platform, name, actions, qualitys)
      VALUES (?, ?, ?, ?, ?)
    `)

    for (const item of state.sources ?? []) {
      const key = sourceKeyOf(item)
      insertSource.run(
        key,
        item.key && item.key !== key ? item.key : null,
        item.fileName ?? '',
        item.category ?? '',
        item.type ?? (item.category === '自定义' ? 'custom' : 'auto'),
        item.md5 ?? '',
        item.customKey ?? null,
        item.name ?? '',
        item.version ?? '',
        item.author ?? '',
        item.description ?? '',
        item.homepage ?? '',
        item.enabled === false ? 0 : 1,
        item.addedAt ?? new Date().toISOString(),
      )
      for (const [platform, info] of Object.entries(item.platforms ?? {}) as Array<[Platform, SourcePlatformInfo]>) {
        insertPlatform.run(
          key,
          platform,
          info?.name ?? platform,
          JSON.stringify(info?.actions ?? []),
          JSON.stringify(info?.qualitys ?? []),
        )
      }
    }

    const insertHealth = connection.prepare(`
      INSERT INTO health (
        source_key, platform, failures, until, last_success,
        success_count, fail_count, avg_ms, score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const [key, platforms] of Object.entries(state.health ?? {})) {
      for (const [platform, info] of Object.entries(platforms ?? {})) {
        insertHealth.run(
          key,
          platform,
          Number(info?.failures ?? 0),
          info?.until ?? null,
          info?.lastSuccess ?? null,
          Number(info?.successCount ?? 0),
          Number(info?.failCount ?? 0),
          Number(info?.avgMs ?? 0),
          Number(info?.score ?? 0),
        )
      }
    }

    const insertSession = connection.prepare(`
      INSERT INTO sessions (token, csrf, created_at, expires_at) VALUES (?, ?, ?, ?)
    `)
    for (const [token, session] of Object.entries(state.sessions ?? {})) {
      insertSession.run(token, session.csrf, session.createdAt, session.expiresAt)
    }
}

function writeStateToDatabase(state: AppState): void {
  transaction(connection => writeStateToDatabaseWithConnection(connection, state))
}

export async function readState(): Promise<AppState> {
  if (cache) return cache
  cache = readStateFromDatabase()
  cache.sessions ??= {}
  cache.health ??= {}
  cache.sources ??= []
  return cache
}

export function resetStateCache(): void {
  cache = null
}

export async function updateState(mutator: (draft: AppState) => void | Promise<void>): Promise<AppState | null> {
  // 每次写入都接在“已吞掉错误”的链后面，避免一次临时失败导致后续所有写入永久 reject。
  const previous = writing.catch(() => {})
  const current = previous.then(async () => {
    const state = await readState()
    await mutator(state)
    writeStateToDatabase(state)
  })
  writing = current
  await current
  return cache
}

export async function updateStateHealth(platform: Platform, updates: Record<string, HealthInfo>): Promise<void> {
  const previous = writing.catch(() => {})
  const current = previous.then(async () => {
    const state = await readState()
    const now = new Date().toISOString()
    for (const [key, update] of Object.entries(updates)) {
      const health = state.health[key] ??= {}
      const info: HealthInfo = health[platform] ??= {
        failures: 0,
        until: null,
        successCount: 0,
        failCount: 0,
        avgMs: 0,
        score: 0,
        lastSuccess: null,
      }
      Object.assign(info, update, { updatedAt: now })
    }
    const connection = db()
    const statement = connection.prepare(`
      INSERT INTO health (
        source_key, platform, failures, until, last_success,
        success_count, fail_count, avg_ms, score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_key, platform) DO UPDATE SET
        failures = excluded.failures,
        until = excluded.until,
        last_success = excluded.last_success,
        success_count = excluded.success_count,
        fail_count = excluded.fail_count,
        avg_ms = excluded.avg_ms,
        score = excluded.score
    `)
    transaction(inner => {
      for (const key of Object.keys(updates)) {
        const info = state.health[key]?.[platform]
        if (!info) continue
        statement.run(
          key,
          platform,
          Number(info.failures ?? 0),
          info.until ?? null,
          info.lastSuccess ?? null,
          Number(info.successCount ?? 0),
          Number(info.failCount ?? 0),
          Number(info.avgMs ?? 0),
          Number(info.score ?? 0),
        )
      }
    })
  })
  writing = current
  await current
}

export async function ensureSourceToken(): Promise<string> {
  const state = await readState()
  if (state.sourceToken) return state.sourceToken
  const token = crypto.randomBytes(18).toString('base64url')
  await updateState(draft => { draft.sourceToken = token })
  return token
}

export const hashPassword = async (password: string, salt = crypto.randomBytes(16).toString('hex')): Promise<string> => {
  const hash = await new Promise<string>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, value) => error ? reject(error) : resolve(value.toString('hex')))
  })
  return `scrypt$${salt}$${hash}`
}

export async function verifyPassword(password: string, stored?: string | null): Promise<boolean> {
  if (!stored) return false
  const [scheme, salt, expected] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !expected) return false
  const actual = await hashPassword(password, salt)
  const a = Buffer.from(actual.split('$')[2] ?? '', 'hex')
  const b = Buffer.from(expected, 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function ensureAdmin(password: string): Promise<boolean> {
  const state = await readState()
  if (state.admin?.passwordHash) {
    // 早期版本默认管理员名为 admin，这里一次性迁移为 lxgateway，保留原密码。
    if (state.admin.username === 'admin') {
      await updateState(draft => {
        if (draft.admin?.username === 'admin') draft.admin.username = defaultAdminUser
      })
      console.log('[auth] 已将默认管理员用户名 admin 迁移为 lxgateway')
    }
    return false
  }
  if (!password) password = defaultAdminPassword
  const passwordHash = await hashPassword(password)
  await updateState(draft => {
    draft.admin = {
      username: draft.admin?.username ?? defaultAdminUser,
      passwordHash,
      createdAt: draft.admin?.createdAt ?? new Date().toISOString(),
    }
  })
  return true
}

async function migrateLegacyState(): Promise<void> {
  const connection = db()
  if (getSetting(connection, 'initialized', false)) return

  let legacyState = null
  let legacyStateExists = false
  try {
    legacyState = JSON.parse(await fs.readFile(paths.legacyState, 'utf8')) as Partial<AppState>
    legacyStateExists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw new Error(`旧 state.json 无法读取：${(error as Error).message}`)
  }

  const state: AppState = { ...defaultState(), ...(legacyState ?? {}) }
  state.sources ??= []
  state.health ??= {}
  state.sessions ??= {}

  const records = await readLegacyLines<RecordEntry>(paths.legacyRecords)
  const updates = await readLegacyLines<UpdateRecord>(paths.legacyUpdates)

  transaction(inner => {
    writeStateToDatabaseWithConnection(inner, state)
    const insertRecord = inner.prepare(`
      INSERT INTO records (
        request_id, time, source, action, quality, song, name, success,
        source_key, duration_ms, attempts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const insertUpdate = inner.prepare(`
      INSERT INTO updates (time, status, release_tag, payload) VALUES (?, ?, ?, ?)
    `)
    for (const entry of records) {
      insertRecord.run(
        String(entry.id ?? entry.requestId ?? crypto.randomUUID()),
        String(entry.time ?? new Date().toISOString()),
        String(entry.source ?? ''),
        String(entry.action ?? 'musicUrl'),
        entry.quality ?? null,
        entry.song ?? null,
        entry.name ?? null,
        entry.success ? 1 : 0,
        entry.sourceKey ?? null,
        Number(entry.durationMs ?? 0),
        JSON.stringify(entry.attempts ?? []),
      )
    }
    for (const entry of updates) {
      insertUpdate.run(
        String(entry.time ?? new Date().toISOString()),
        String(entry.status ?? 'success'),
        entry.release ?? null,
        JSON.stringify(entry),
      )
    }
    setSetting(inner, 'initialized', true)
  })

  if (legacyStateExists) {
    await fs.rm(paths.legacyState, { force: true })
    await fs.rm(paths.legacyRecords, { force: true })
    await fs.rm(paths.legacyUpdates, { force: true })
  }
}

async function readLegacyLines<T>(file: string): Promise<T[]> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return raw.split('\n').filter(Boolean).map(line => {
      try {
        return JSON.parse(line) as T
      } catch {
        return null
      }
    }).filter((entry): entry is T => Boolean(entry))
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw error
  }
}

export async function initializeStore(): Promise<void> {
  await fs.mkdir(config.dataDir, { recursive: true })
  await fs.mkdir(paths.scripts, { recursive: true })
  await fs.mkdir(paths.custom, { recursive: true })
  await fs.mkdir(paths.musicScript, { recursive: true })
  await migrateLegacyState()
  resetStateCache()
  const state = await readState()
  const unusable = state.sources.filter(item => item.enabled && !Object.keys(item.platforms ?? {}).length)
  if (unusable.length) {
    await updateState(draft => {
      for (const item of draft.sources) {
        if (!Object.keys(item.platforms ?? {}).length) item.enabled = false
      }
    })
  }
  const defaults = defaultRuntimeSettings()
  const current: Record<string, unknown> = state.runtime && typeof state.runtime === 'object' ? state.runtime as unknown as Record<string, unknown> : {}
  const missing = Object.keys(defaults).filter(key => current[key] === undefined)
  if (missing.length) {
    const seeded = { ...defaults, ...current }
    // 仅作为测试/容器初始化开关；正常配置以数据库为准
    if (process.env.SYNC_ON_START !== undefined && current.syncOnStart === undefined) {
      seeded.syncOnStart = String(process.env.SYNC_ON_START).toLowerCase() !== 'false'
    }
    await updateState(draft => {
      draft.runtime = seeded
    })
  }
}
