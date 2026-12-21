import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  config,
  paths,
  standardQualitys,
  PROJECT_AUTHOR,
  DEFAULT_GITHUB_API_URL,
  DOWNLOAD_PROXY_PRESETS,
  normalizeGithubApiUrl,
  runtimeDefaults,
} from '../config/index.js'
import {
  readState,
  updateState,
  readRuntimeConfig,
  updateRuntimeConfig,
  verifyPassword,
  hashPassword,
  listRecords,
  listRecordMetrics,
  recordStats,
  clearRecords,
  pruneRecords,
  listUpdates,
  pruneUpdates,
  clearUpdates,
} from '../store/index.js'
import { getSyncStatus, rescheduleSync, syncRelease } from '../lx/updater.js'
import {
  checkForUpdate,
  getSelfUpdateProgress,
  getSelfUpdateStatus,
  performRollback,
  performSelfUpdate,
} from '../self-update/index.js'
import { getCacheStats, testSource, invalidateCache } from '../gateway/resolver.js'
import { invalidateScriptCache } from '../gateway/script-cache.js'
import { inspectScript } from '../lx/runtime.js'
import { publicRanking } from '../gateway/ranking.js'
import { asRecord, errorMessage, isPlatform, json, readJson } from './respond.js'
import { clientAddress, rateLimit } from './rate-limit.js'
import { rememberRequestOrigin, requestOrigin } from './origin.js'
import { generateSourceScript } from '../gateway/source-script.js'
import type { JsonBody } from './respond.js'
import type { Platform, RuntimeConfig, SessionInfo, SourceEntry, SourcePlatformInfo } from '../types.js'

const SESSION_COOKIE = 'lxgateway_session'
const CSRF_COOKIE = 'lxgateway_csrf'
const SESSION_TTL = config.sessionTtlMs
const publicRuntimeConfig = <T extends Record<string, unknown>>(config: T): T => ({
  ...config,
  githubToken: config.githubToken ? '********' : '',
})

const parseCookies = (header: string | undefined): Record<string, string> => Object.fromEntries(String(header ?? '').split(';').map(part => {
  const index = part.indexOf('=')
  return index < 0 ? [] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())]
}).filter(pair => pair.length === 2)) as Record<string, string>

const cookie = (name: string, value: string, options: { httpOnly?: boolean; maxAge?: number; secure?: boolean } = {}): string => {
  const attrs = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax']
  if (options.httpOnly) attrs.push('HttpOnly')
  if (options.secure) attrs.push('Secure')
  if (options.maxAge !== undefined) attrs.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge / 1000))}`)
  return attrs.join('; ')
}

const isSecureRequest = (req: IncomingMessage): boolean => {
  if ((req.socket as typeof req.socket & { encrypted?: boolean }).encrypted) return true
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'https'
}

interface AdminAuth {
  token: string
  session: SessionInfo
  cookies: Record<string, string>
}

async function currentSession(req: IncomingMessage): Promise<AdminAuth | null> {
  const cookies = parseCookies(req.headers.cookie)
  const token = cookies[SESSION_COOKIE]
  if (!token) return null
  const state = await readState()
  const session = state.sessions?.[token]
  if (!session || Date.parse(session.expiresAt) < Date.now()) return null
  return { token, session, cookies }
}

async function requireAdmin(req: IncomingMessage, res: ServerResponse): Promise<AdminAuth | null> {
  const auth = await currentSession(req)
  if (!auth) {
    json(res, 401, { code: 1, message: '请先登录' })
    return null
  }
  const csrfHeader = req.headers['x-csrf-token']
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '') && csrfHeader !== auth.session.csrf) {
    json(res, 403, { code: 1, message: 'CSRF 校验失败' })
    return null
  }
  return auth
}

const keyOf = (item: Pick<SourceEntry, 'category' | 'fileName' | 'name'>): string => `${item.category ?? ''}/${item.fileName ?? ''}/${item.name ?? ''}`

function publicSource(source: SourceEntry) {
  const key = keyOf(source)
  return {
    key,
    sourceKey: source.sourceKey ?? key,
    scriptKey: source.key ?? '',
    name: source.name,
    version: source.version,
    author: source.author || PROJECT_AUTHOR,
    description: source.description,
    homepage: source.homepage,
    category: source.category,
    type: source.type ?? (source.category === '自定义' ? 'custom' : 'auto'),
    md5: source.md5 ?? '',
    fileName: source.fileName,
    enabled: source.enabled,
    platforms: source.platforms,
    custom: source.type === 'custom' || source.category === '自定义',
  }
}

function normalizeCustomPlatforms(platforms: unknown): Partial<Record<Platform, SourcePlatformInfo>> {
  const result: Partial<Record<Platform, SourcePlatformInfo>> = {}
  for (const [platform, rawInfo] of Object.entries(asRecord(platforms))) {
    if (!isPlatform(platform) || platform === 'local') continue
    const info = asRecord(rawInfo)
    const actions = Array.isArray(info.actions)
      ? [...new Set(info.actions.map(String).filter(Boolean))]
      : []
    // 只聚合支持播放地址的脚本；脚本声明了 actions 但不含 musicUrl 时跳过该平台。
    if (actions.length && !actions.includes('musicUrl')) continue
    const rawQualitys = Array.isArray(info.qualitys) ? info.qualitys.map(String).map(q => q.trim()).filter(Boolean) : []
    // 保留脚本声明的非标准音质（192k/hires 等），只做去重和数量限制。
    const qualitys = [...new Set(rawQualitys)].slice(0, 20)
    result[platform] = {
      name: String(info.name ?? platform).slice(0, 80),
      type: 'music',
      actions: actions.length ? actions : ['musicUrl'],
      qualitys: qualitys.length ? qualitys : [...standardQualitys],
    }
  }
  return result
}

function sanitizeFileName(name: unknown): string {
  return String(name ?? 'custom.js').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(-120)
}

export async function handleAdminApi(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  const state = await readState()

  if (pathname === '/api/admin/login' && req.method === 'POST') {
    const limited = rateLimit(`login:${clientAddress(req)}`, 10, 5 * 60_000)
    if (!limited.allowed) {
      return json(res, 429, { code: 1, message: '登录尝试过于频繁，请稍后再试' }, {
        'Retry-After': String(limited.retryAfter),
      })
    }
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    if (!state.admin?.passwordHash || String(body.username ?? '') !== state.admin.username || !await verifyPassword(String(body.password ?? ''), state.admin.passwordHash)) {
      return json(res, 401, { code: 1, message: '用户名或密码错误' })
    }
    const token = crypto.randomBytes(32).toString('hex')
    const csrf = crypto.randomBytes(24).toString('hex')
    await updateState(draft => {
      for (const [key, session] of Object.entries(draft.sessions ?? {})) {
        if (Date.parse(session.expiresAt) < Date.now()) delete draft.sessions[key]
      }
      draft.sessions[token] = { csrf, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + SESSION_TTL).toISOString() }
    })
    const secure = isSecureRequest(req)
    return json(res, 200, { code: 0, csrf }, {
      'Set-Cookie': [
        cookie(SESSION_COOKIE, token, { httpOnly: true, maxAge: SESSION_TTL, secure }),
        cookie(CSRF_COOKIE, csrf, { maxAge: SESSION_TTL, secure }),
      ],
    })
  }

  if (pathname === '/api/admin/session' && req.method === 'GET') {
    const auth = await currentSession(req)
    if (!auth) return json(res, 401, { code: 1, message: '请先登录' })
    return json(res, 200, {
      code: 0,
      csrf: auth.session.csrf,
      username: state.admin?.username,
    })
  }

  if (pathname === '/api/admin/logout' && req.method === 'POST') {
    const auth = await currentSession(req)
    if (auth) {
      await updateState(draft => {
        delete draft.sessions[auth.token]
      })
    }
    const secure = isSecureRequest(req)
    return json(res, 200, { code: 0 }, {
      'Set-Cookie': [
        cookie(SESSION_COOKIE, '', { maxAge: 0, secure }),
        cookie(CSRF_COOKIE, '', { maxAge: 0, secure }),
      ],
    })
  }

  const auth = await requireAdmin(req, res)
  if (!auth) return

  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const origin = await rememberRequestOrigin(req)
    const runtimeConfig = await readRuntimeConfig()
    const sourceUrl = state.sourceToken ? `${origin}/${state.sourceToken}` : null
    const resolveUrl = state.sourceToken ? `${origin}/${state.sourceToken}/api/resolve` : null
    const lanOrigin = runtimeConfig.lanOrigin || ''
    const lanSourceUrl = state.sourceToken && lanOrigin ? `${lanOrigin}/${state.sourceToken}` : null
    const lanResolveUrl = state.sourceToken && lanOrigin ? `${lanOrigin}/${state.sourceToken}/api/resolve` : null
    return json(res, 200, {
      code: 0,
      release: state.release,
      sources: state.sources.length,
      enabled: state.sources.filter(item => item.enabled).length,
      health: state.health,
      sync: (() => {
        const status = getSyncStatus()
        return {
          ...status,
          running: Boolean(status.syncing),
          lastSync: state.release?.syncedAt ?? status.lastSync,
          lastCheck: state.release?.checkedAt ?? status.lastCheck,
          lastSuccessSync: state.release?.syncedAt ?? null,
        }
      })(),
      cache: getCacheStats(),
      config: publicRuntimeConfig({
        syncIntervalHours: runtimeConfig.syncIntervalHours,
        syncOnStart: runtimeConfig.syncOnStart,
        sourceName: runtimeConfig.sourceName,
        sourceOrigin: runtimeConfig.sourceOrigin,
        lanOrigin: runtimeConfig.lanOrigin,
        obfuscateSource: runtimeConfig.obfuscateSource,
        githubApiUrl: normalizeGithubApiUrl(runtimeConfig.githubApiUrl ?? DEFAULT_GITHUB_API_URL),
        githubToken: runtimeConfig.githubToken,
        downloadProxyTemplate: runtimeConfig.downloadProxyTemplate,
        cacheTtlSeconds: runtimeConfig.cacheTtlSeconds,
        verifyPlayback: runtimeConfig.verifyPlayback,
        verifyTimeoutMs: runtimeConfig.verifyTimeoutMs,
        mediaProxy: runtimeConfig.mediaProxy,
        cooldownSeconds: runtimeConfig.cooldownSeconds,
        failureThreshold: runtimeConfig.failureThreshold,
        resolveBudgetMs: runtimeConfig.resolveBudgetMs,
        requestTimeoutMs: runtimeConfig.requestTimeoutMs,
        maxParallelCandidates: runtimeConfig.maxParallelCandidates,
        hedgeDelayMs: runtimeConfig.hedgeDelayMs,
        alwaysHighestQuality: runtimeConfig.alwaysHighestQuality,
        healthScoreHalfLifeHours: runtimeConfig.healthScoreHalfLifeHours,
        maxRecordAgeDays: runtimeConfig.maxRecordAgeDays,
        maxRecordRows: runtimeConfig.maxRecordRows,
      }),
      sourceRoute: state.sourceToken ? `/${state.sourceToken}` : null,
      resolveRoute: state.sourceToken ? `/${state.sourceToken}/api/resolve` : null,
      sourceUrl,
      resolveUrl,
      lanOrigin,
      lanSourceUrl,
      lanResolveUrl,
      legacySourceRoute: Boolean(state.legacySourceRoute),
    })
  }

  if (pathname === '/api/admin/runtime' && req.method === 'GET') {
    const runtimeConfig = await readRuntimeConfig()
    return json(res, 200, {
      code: 0,
      config: publicRuntimeConfig({ ...runtimeConfig, githubApiUrl: normalizeGithubApiUrl(runtimeConfig.githubApiUrl) }),
      downloadProxyPresets: DOWNLOAD_PROXY_PRESETS,
      defaults: runtimeDefaults,
      githubApiUrlReadOnly: true,
    })
  }

  if (pathname === '/api/admin/runtime' && req.method === 'PUT') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    const runtimeConfig = await readRuntimeConfig()
    const allowedKeys: Array<keyof RuntimeConfig> = [
      'syncIntervalHours',
      'syncOnStart',
      'sourceName',
      'sourceOrigin',
      'lanOrigin',
      'obfuscateSource',
      'githubToken',
      'downloadProxyTemplate',
      'cacheTtlSeconds',
      'verifyPlayback',
      'verifyTimeoutMs',
      'mediaProxy',
      'cooldownSeconds',
      'failureThreshold',
      'resolveBudgetMs',
      'requestTimeoutMs',
      'maxParallelCandidates',
      'hedgeDelayMs',
      'alwaysHighestQuality',
      'healthScoreHalfLifeHours',
      'maxRecordAgeDays',
      'maxRecordRows',
    ]
    const updates: Record<string, unknown> = {}
    for (const key of allowedKeys) {
      if (body[key] === undefined) continue
      if (key === 'syncIntervalHours') updates[key] = Number(body[key])
      else if (key === 'verifyPlayback' || key === 'mediaProxy' || key === 'obfuscateSource' || key === 'alwaysHighestQuality') updates[key] = body[key] !== false && String(body[key]).toLowerCase() !== 'false'
      else if (key === 'sourceName') {
        const value = String(body[key] ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 80)
        updates[key] = value || runtimeDefaults.sourceName
      }
      else if (key === 'sourceOrigin') {
        const value = String(body[key] ?? '').trim().replace(/\/+$/, '')
        if (!value) {
          updates[key] = ''
        } else {
          try {
            const parsed = new URL(value)
            if (!/^https?:$/.test(parsed.protocol)) throw new Error('invalid protocol')
            updates[key] = parsed.origin
          } catch {
            return json(res, 400, { code: 1, message: '访问来源地址必须是合法的 http(s) 地址' })
          }
        }
      }
      else if (key === 'lanOrigin') {
        const value = String(body[key] ?? '').trim().replace(/\/+$/, '')
        if (!value) {
          updates[key] = ''
        } else {
          try {
            const parsed = new URL(value)
            if (!/^https?:$/.test(parsed.protocol)) throw new Error('invalid protocol')
            updates[key] = parsed.origin
          } catch {
            return json(res, 400, { code: 1, message: '局域网地址必须是合法的 http(s) 地址' })
          }
        }
      }
      else if (key === 'githubToken') {
        const value = String(body[key] ?? '').trim()
        if (value === '********') continue
        updates[key] = value.slice(0, 512)
      }
      else if (['cacheTtlSeconds', 'verifyTimeoutMs', 'cooldownSeconds', 'failureThreshold', 'resolveBudgetMs', 'requestTimeoutMs', 'maxParallelCandidates', 'hedgeDelayMs', 'healthScoreHalfLifeHours', 'maxRecordAgeDays', 'maxRecordRows'].includes(key)) updates[key] = Number(body[key])
      else updates[key] = body[key]
    }
    if (updates.syncIntervalHours !== undefined) updates.syncIntervalHours = Math.max(1, Math.trunc(Number(updates.syncIntervalHours)))
    if (updates.cacheTtlSeconds !== undefined) updates.cacheTtlSeconds = Math.max(0, Math.trunc(Number(updates.cacheTtlSeconds)))
    if (updates.verifyTimeoutMs !== undefined) updates.verifyTimeoutMs = Math.max(500, Math.min(20000, Math.trunc(Number(updates.verifyTimeoutMs))))
    if (updates.cooldownSeconds !== undefined) updates.cooldownSeconds = Math.max(0, Math.trunc(Number(updates.cooldownSeconds)))
    if (updates.failureThreshold !== undefined) updates.failureThreshold = Math.max(1, Math.trunc(Number(updates.failureThreshold)))
    if (updates.resolveBudgetMs !== undefined) updates.resolveBudgetMs = Math.max(3000, Math.min(120000, Math.trunc(Number(updates.resolveBudgetMs))))
    if (updates.requestTimeoutMs !== undefined) updates.requestTimeoutMs = Math.max(1000, Math.trunc(Number(updates.requestTimeoutMs)))
    if (updates.maxParallelCandidates !== undefined) updates.maxParallelCandidates = Math.max(1, Math.min(8, Math.trunc(Number(updates.maxParallelCandidates))))
    if (updates.hedgeDelayMs !== undefined) updates.hedgeDelayMs = Math.max(0, Math.min(10000, Math.trunc(Number(updates.hedgeDelayMs))))
    if (updates.healthScoreHalfLifeHours !== undefined) updates.healthScoreHalfLifeHours = Math.max(1, Math.trunc(Number(updates.healthScoreHalfLifeHours)))
    if (updates.maxRecordAgeDays !== undefined) updates.maxRecordAgeDays = Math.max(1, Math.trunc(Number(updates.maxRecordAgeDays)))
    if (updates.maxRecordRows !== undefined) updates.maxRecordRows = Math.max(100, Math.min(2_000_000, Math.trunc(Number(updates.maxRecordRows))))
    if (Object.keys(updates).length) {
      await updateRuntimeConfig(draft => {
        Object.assign(draft, updates as Partial<RuntimeConfig>)
      })
      if (updates.syncIntervalHours !== undefined) await rescheduleSync()
      if (updates.alwaysHighestQuality !== undefined) invalidateCache()
    }
    const nextConfig = await readRuntimeConfig()
    return json(res, 200, {
      code: 0,
      config: publicRuntimeConfig({ ...nextConfig, githubApiUrl: normalizeGithubApiUrl(nextConfig.githubApiUrl) }),
    })
  }

  if (pathname === '/api/admin/source-route' && req.method === 'POST') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    if (body.legacySourceRoute === true) {
      return json(res, 400, { code: 1, message: '不再支持开启固定 /source.js 与 /api/resolve 路由' })
    }
    const nextToken = crypto.randomBytes(18).toString('base64url')
    await updateState(draft => {
      draft.sourceToken = nextToken
      draft.legacySourceRoute = false
    })
    return json(res, 200, { code: 0, route: `/${nextToken}`, resolveRoute: `/${nextToken}/api/resolve` })
  }

  if (pathname === '/api/admin/source-script' && req.method === 'GET') {
    const generated = await generateSourceScript(req)
    if (!generated) return json(res, 404, { code: 1, message: '音源地址不存在' })
    const token = generated.route.slice(1)
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Length': Buffer.byteLength(generated.script),
      'Content-Disposition': `attachment; filename="lxgateway-${token}.js"`,
      'Cache-Control': 'no-store',
    })
    res.end(generated.script)
    return
  }

  if (pathname === '/api/admin/sources' && req.method === 'GET') {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    const platform = url.searchParams.get('platform') ?? ''
    const quality = url.searchParams.get('quality') || null
    const runtimeConfig = await readRuntimeConfig()
    const ranking = isPlatform(platform) && platform !== 'local'
      ? { platform, quality, items: publicRanking(state, platform, quality, runtimeConfig) }
      : null
    return json(res, 200, {
      code: 0,
      sources: state.sources.map(publicSource),
      health: state.health,
      ranking,
    })
  }

  if (pathname === '/api/admin/source/test' && req.method === 'POST') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    if (!body.key || !isPlatform(body.platform) || body.platform === 'local') return json(res, 400, { code: 1, message: '参数错误' })
    try {
      return json(res, 200, await testSource({
        sourceKey: String(body.key),
        platform: body.platform,
        quality: String(body.quality ?? '128k'),
        info: asRecord(body.info),
      }))
    } catch (error) {
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  if (pathname === '/api/admin/source' && req.method === 'PATCH') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    await updateState(draft => {
      const source = draft.sources.find(item => keyOf(item) === String(body.key ?? ''))
      if (!source) return
      if (typeof body.enabled === 'boolean') source.enabled = body.enabled
    })
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/source/custom' && req.method === 'POST') {
    let body
    try { body = await readJson(req, 8 * 1024 * 1024) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    const code = String(body.code ?? '')
    if (!code.trim()) return json(res, 400, { code: 1, message: '脚本内容不能为空' })
    if (code.length > 2 * 1024 * 1024) return json(res, 400, { code: 1, message: '脚本超过 2MB 限制' })
    let inspected
    try {
      inspected = await inspectScript(code, { name: '自定义音源', file: 'custom.js' })
    } catch (error) {
      return json(res, 400, { code: 1, message: '脚本初始化失败：' + errorMessage(error) })
    }
    const platforms = normalizeCustomPlatforms(inspected.platforms)
    if (!Object.keys(platforms).length) return json(res, 400, { code: 1, message: '脚本未声明可播放的平台' })
    const fileName = sanitizeFileName(body.fileName ?? inspected.name ?? 'custom.js')
    const customKey = `${crypto.randomBytes(8).toString('hex')}-${fileName}`
    const entryKey = `自定义/${fileName}/${inspected.name ?? fileName}`
    const previous = state.sources.find(item => keyOf(item) === entryKey && (item.type === 'custom' || item.category === '自定义'))
    const oldCustomKey = previous?.customKey
    await fsp.mkdir(paths.custom, { recursive: true })
    await fsp.writeFile(path.join(paths.custom, customKey), code, { mode: 0o600 })
    const entry: SourceEntry = {
      key: entryKey,
      fileName,
      category: '自定义',
      type: 'custom' as const,
      customKey,
      name: String(inspected.name ?? fileName).slice(0, 120),
      version: String(inspected.version ?? '').slice(0, 60),
      author: String(inspected.author ?? '').slice(0, 120),
      description: String(inspected.description ?? '').slice(0, 300),
      homepage: String(inspected.homepage ?? '').slice(0, 300),
      platforms,
      enabled: true,
      addedAt: new Date().toISOString(),
    }
    try {
      await updateState(draft => {
        const index = draft.sources.findIndex(item => keyOf(item) === entry.key)
        if (index >= 0) draft.sources.splice(index, 1)
        draft.sources.unshift(entry)
      })
      invalidateCache()
      invalidateScriptCache()
      if (oldCustomKey && oldCustomKey !== customKey) {
        await fsp.rm(path.join(paths.custom, oldCustomKey), { force: true }).catch(() => {})
      }
      return json(res, 200, { code: 0, source: publicSource(entry) })
    } catch (error) {
      await fsp.rm(path.join(paths.custom, customKey), { force: true }).catch(() => {})
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  if (pathname === '/api/admin/source/custom' && req.method === 'DELETE') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    const target = state.sources.find(item => keyOf(item) === String(body.key ?? '') && item.category === '自定义')
    if (!target) return json(res, 404, { code: 1, message: '自定义音源不存在' })
    await updateState(draft => {
      draft.sources = draft.sources.filter(item => keyOf(item) !== String(body.key ?? '') && item.sourceKey !== String(body.key ?? ''))
      delete draft.health[target.sourceKey ?? keyOf(target)]
    })
    if (target.customKey) await fsp.rm(path.join(paths.custom, target.customKey), { force: true }).catch(() => {})
    invalidateCache()
    invalidateScriptCache()
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/password' && req.method === 'POST') {
    let body
    try { body = await readJson(req) } catch { return json(res, 400, { code: 1, message: '请求格式错误' }) }
    const password = String(body.password ?? '')
    if (password.length < 8) return json(res, 400, { code: 1, message: '密码至少 8 位' })
    const passwordHash = await hashPassword(password)
    await updateState(draft => {
      if (!draft.admin) return
      draft.admin.passwordHash = passwordHash
    })
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/records' && req.method === 'GET') {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    const platform = url.searchParams.get('platform') ?? ''
    const result = url.searchParams.get('result') ?? ''
    const keyword = (url.searchParams.get('keyword') ?? '').toLowerCase()
    const records = listRecords({ platform, result, keyword, limit: 500 })
    const stats = recordStats(listRecordMetrics({ platform, result, keyword }))
    return json(res, 200, { code: 0, records, stats })
  }

  if (pathname === '/api/admin/records' && req.method === 'DELETE') {
    clearRecords()
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/records/prune' && req.method === 'POST') {
    const runtimeConfig = await readRuntimeConfig()
    // keep=0 表示只按时间清理，不能因为“保留最新 N 条”把未过期记录一起删掉。
    pruneRecords(runtimeConfig.maxRecordAgeDays, runtimeConfig.maxRecordRows)
    pruneUpdates(runtimeConfig.maxRecordAgeDays, 0)
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/sync' && req.method === 'POST') {
    try {
      const result = await syncRelease({ force: true, trigger: 'manual' })
      await rescheduleSync()
      return json(res, 200, { code: 0, result })
    } catch (error) {
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  if (pathname === '/api/admin/updates' && req.method === 'GET') {
    return json(res, 200, { code: 0, records: listUpdates(200) })
  }

  if (pathname === '/api/admin/updates/clear' && req.method === 'POST') {
    clearUpdates()
    return json(res, 200, { code: 0 })
  }

  if (pathname === '/api/admin/system/update' && req.method === 'GET') {
    const status = await getSelfUpdateStatus()
    return json(res, 200, { code: 0, ...status })
  }

  if (pathname === '/api/admin/system/check' && req.method === 'POST') {
    try {
      const latest = await checkForUpdate(true)
      return json(res, 200, { code: 0, latest })
    } catch (error) {
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  if (pathname === '/api/admin/system/update' && req.method === 'POST') {
    try {
      const result = await performSelfUpdate()
      return json(res, 200, { code: 0, ...result })
    } catch (error) {
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  if (pathname === '/api/admin/system/update/status' && req.method === 'GET') {
    const progress = await getSelfUpdateProgress()
    return json(res, 200, { code: 0, ...progress })
  }

  if (pathname === '/api/admin/system/update/rollback' && req.method === 'POST') {
    try {
      const result = await performRollback()
      return json(res, 200, { code: 0, ...result })
    } catch (error) {
      return json(res, 500, { code: 1, message: errorMessage(error) })
    }
  }

  return json(res, 404, { code: 1, message: '接口不存在' })
}
