import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { config } from '../config/index.js'
import {
  initialize,
  ensureAdmin,
  resetStateCache,
  readState,
  readRuntimeConfig,
  ensureSourceToken,
  pruneRecords,
  pruneUpdates,
} from '../store/index.js'
import { generateSourceScript } from '../gateway/source-script.js'
import { requestOrigin } from './origin.js'
import { resolveMusicUrl } from '../gateway/resolver.js'
import { resolveLyric, resolvePic } from '../gateway/metadata.js'
import { handleAdminApi } from './admin.js'
import { getSyncStatus, startScheduler } from '../lx/updater.js'
import { handleMediaProxy } from '../gateway/media-proxy.js'
import { asRecord, errorMessage, isPlatform, json, readBody } from './respond.js'
import { serveStatic, staticContentType } from './static.js'
import { clientAddress, rateLimit } from './rate-limit.js'

function clientAgentType(agent: string): { type: string; label: string } {
  const lower = agent.toLowerCase()
  if (!lower) return { type: 'unknown', label: '未知客户端' }
  if (/lx-music|lxmusic|lx music|lxmusicdesktop/.test(lower)) return { type: 'lx-music', label: 'LX Music' }
  if (/electron/.test(lower)) return { type: 'desktop', label: '桌面客户端' }
  if (/android/.test(lower)) return { type: 'android', label: 'Android 客户端' }
  if (/iphone|ipad|ios|ipod/.test(lower)) return { type: 'ios', label: 'iOS 客户端' }
  if (/harmony|harmonyos/.test(lower)) return { type: 'harmony', label: '鸿蒙客户端' }
  if (/mobile/.test(lower)) return { type: 'mobile', label: '移动客户端' }
  if (/curl|wget|postman|python|node-fetch|undici|axios/.test(lower)) return { type: 'script', label: '脚本请求' }
  if (/mozilla|chrome|safari|edge|firefox|webkit/.test(lower)) return { type: 'browser', label: '浏览器' }
  return { type: 'other', label: '其他客户端' }
}

function safeStaticPath(root: string, relative: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(relative)
  } catch {
    return null
  }
  const base = path.resolve(root)
  const target = path.resolve(base, decoded)
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) return null
  return target
}

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

function accessLog(line: string): void {
  const text = `${new Date().toISOString()} ${line}\n`
  console.log(`[access] ${line}`)
  try {
    const target = path.join(config.dataDir, 'access.log')
    fs.appendFileSync(target, text)
    if (fs.statSync(target).size > 5 * 1024 * 1024) fs.truncateSync(target, 0)
  } catch {}
}

function isPublicRoute(pathname: string, sourceToken?: string): boolean {
  if (pathname === '/' || pathname === '/healthz') return true
  if (!sourceToken) return false
  const tokenRoute = `/${sourceToken}`
  return pathname === tokenRoute ||
    pathname === `${tokenRoute}/` ||
    pathname === `${tokenRoute}.js` ||
    pathname.startsWith(`${tokenRoute}/`)
}

// 部分客户端（如 LX Music 移动端）会把 body 再 JSON.stringify 一次，
// 导致解析结果是字符串而不是对象，这里逐层解开。
function parseJsonBody(raw: string): unknown {
  let value: unknown = JSON.parse(raw.trim())
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth += 1) {
    value = JSON.parse(value)
  }
  return value
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const pathname = url.pathname
  const method = req.method ?? 'GET'
  const agent = String(req.headers['user-agent'] ?? '').slice(0, 110)
  const quiet = pathname === '/healthz' ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname.startsWith('/web/') ||
    pathname.startsWith('/api/admin/')
  if (!quiet) {
    accessLog(`${method} ${pathname} ip=${clientAddress(req)} host=${String(req.headers.host ?? '')} origin=${String(req.headers.origin ?? '')} ct=${String(req.headers['content-type'] ?? '')} ua="${agent}"`)
    res.on('close', () => {
      if (!res.writableEnded) accessLog(`ABORT ${method} ${pathname} ip=${clientAddress(req)} ua="${agent}"`)
    })
  }
  let publicRoute = false
  try {
    if (pathname === '/healthz') return json(res, 200, { code: 0, status: 'ok', ...getSyncStatus() })

    const state = await readState()
    publicRoute = isPublicRoute(pathname, state.sourceToken ?? undefined)
    if (req.method === 'OPTIONS' && isPublicRoute(pathname, state.sourceToken ?? undefined)) {
      res.writeHead(204, corsHeaders)
      return res.end()
    }
    const sourceToken = state.sourceToken
    const tokenRoute = sourceToken ? `/${sourceToken}` : ''
    const isTokenRoute = sourceToken && (
      pathname === tokenRoute ||
      pathname === `${tokenRoute}/` ||
      pathname === `${tokenRoute}.js`
    )
    const isLegacyRoute = pathname === '/source.js' && state.legacySourceRoute
    const origin = await requestOrigin(req, url)
    if ((isTokenRoute || isLegacyRoute) && req.method === 'GET') {
      const generated = await generateSourceScript(req, url)
      if (!generated) return json(res, 404, { code: 1, message: '音源地址不存在' })
      const script = generated.script
      console.log(`[source] GET ${pathname} <- ${clientAddress(req)} ua="${String(req.headers['user-agent'] ?? '').slice(0, 80)}"`)
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(script),
        'Cache-Control': 'no-cache',
        'Content-Disposition': 'attachment; filename="lxgateway-source.js"',
        'X-Content-Type-Options': 'nosniff',
        ...corsHeaders,
      })
      return res.end(script)
    }

    const mediaPrefix = tokenRoute ? `${tokenRoute}/media/` : ''
    if (mediaPrefix && pathname.startsWith(mediaPrefix) && (req.method === 'GET' || req.method === 'HEAD')) {
      return handleMediaProxy(req, res, pathname.slice(mediaPrefix.length))
    }

    const tokenResolveRoute = sourceToken ? `/${sourceToken}/api/resolve` : null
    const isResolveRoute = (tokenResolveRoute && pathname === tokenResolveRoute) ||
      (state.legacySourceRoute && pathname === '/api/resolve')
    if (isResolveRoute && req.method === 'POST') {
      const resolveStarted = Date.now()
      const limited = rateLimit(`resolve:${clientAddress(req)}`, 240, 60_000)
      if (!limited.allowed) {
        accessLog(`RATE-LIMIT ${pathname} ip=${clientAddress(req)}`)
        return json(res, 429, { code: 1, message: '请求过于频繁，请稍后再试' }, {
          'Retry-After': String(limited.retryAfter),
          ...corsHeaders,
        })
      }
      const rawBody = await readBody(req)
      accessLog(`BODY ${pathname} ip=${clientAddress(req)} ${rawBody.slice(0, 400)}`)
      let parsedBody: unknown
      try {
        parsedBody = parseJsonBody(rawBody)
      } catch {
        accessLog(`BAD-JSON ${pathname} ip=${clientAddress(req)}`)
        return json(res, 400, { code: 1, message: '请求体不是合法 JSON' }, corsHeaders)
      }
      const body = asRecord(parsedBody)
      const action = String(body.action)
      const info = asRecord(body.info)
      const client = {
        ip: clientAddress(req),
        ...clientAgentType(agent),
      }
      const requestedQuality = String(info.type ?? '')
      const qualityRequest = action === 'musicUrl'
        ? ` requestedQuality=${requestedQuality || '-'}`
        : ` type=${requestedQuality || '-'}`
      console.log(`[resolve] ${String(body.source)} action=${action}${qualityRequest} <- ${clientAddress(req)} ua="${String(req.headers['user-agent'] ?? '').slice(0, 80)}"`)
      if (!isPlatform(body.source) || body.source === 'local' || !['musicUrl', 'lyric', 'pic'].includes(action)) {
        accessLog(`REJECT ${pathname} ip=${clientAddress(req)} source=${String(body.source)} action=${String(body.action)}`)
        return json(res, 400, { code: 1, message: '不支持的请求' }, corsHeaders)
      }
      const result = action === 'musicUrl'
        ? await resolveMusicUrl({
            source: body.source,
            action,
            info,
            mediaBase: tokenRoute ? `${origin}${tokenRoute}/media` : null,
            client,
          })
        : action === 'lyric'
          ? await resolveLyric({ source: body.source, info })
          : await resolvePic({ source: body.source, info })
      const actualQuality = action === 'musicUrl' && result.code === 0
        ? String(('actualQuality' in result && result.actualQuality) || ('quality' in result && result.quality) || '')
        : ''
      const qualityResult = action === 'musicUrl'
        ? ` requestedQuality=${requestedQuality || '-'} actualQuality=${actualQuality || '-'}`
        : ''
      const outcome = result.code === 0
        ? `ok${'provider' in result && result.provider ? ` via=${result.provider}` : ''}`
        : String(result.message ?? '')
      const duration = Date.now() - resolveStarted
      console.log(`[resolve] ${String(body.source)} ${action} -> code=${result.code} ${outcome}${qualityResult} ${duration}ms`)
      accessLog(`RESULT ${pathname} ip=${clientAddress(req)} source=${String(body.source)} action=${action} code=${result.code}${qualityResult} ${String(result.message ?? '').slice(0, 120)} ${duration}ms`)
      return json(res, result.code === 0 ? 200 : 502, result, corsHeaders)
    }
    if (isResolveRoute) {
      accessLog(`METHOD-NOT-ALLOWED ${pathname} method=${method} ip=${clientAddress(req)} ua="${agent}"`)
      return json(res, 405, { code: 1, message: '解析接口只支持 POST' }, { ...corsHeaders, Allow: 'POST, OPTIONS' })
    }

    if (pathname.startsWith('/api/admin/')) return handleAdminApi(req, res, pathname)

    if (pathname === '/admin') {
      res.writeHead(301, { Location: `/admin/${url.search}` })
      return res.end()
    }
    if (pathname.startsWith('/admin/')) {
      const relative = pathname === '/admin/' ? 'index.html' : pathname.slice('/admin/'.length)
      const file = safeStaticPath(path.join(config.publicDir, 'admin-ui'), relative)
      if (!file) return json(res, 404, { code: 1, message: 'Not Found' })
      if (path.extname(file)) return serveStatic(res, file, staticContentType(file))
      return serveStatic(res, path.join(config.publicDir, 'admin-ui', 'index.html'), 'text/html; charset=utf-8')
    }
    if (pathname.startsWith('/web/admin-ui/')) {
      const target = `/admin/${pathname.slice('/web/admin-ui/'.length)}${url.search}`
      res.writeHead(301, { Location: target })
      return res.end()
    }
    if (pathname === '/') return serveStatic(res, path.join(config.publicDir, 'index.html'), 'text/html; charset=utf-8')
    if (pathname.startsWith('/web/')) {
      const file = safeStaticPath(config.publicDir, pathname.slice(5))
      if (!file) return json(res, 404, { code: 1, message: 'Not Found' })
      return serveStatic(res, file, staticContentType(pathname))
    }

    return json(res, 404, { code: 1, message: 'Not Found' })
  } catch (error) {
    console.error('[server]', error)
    return json(res, 500, { code: 1, message: errorMessage(error) }, publicRoute ? corsHeaders : undefined)
  }
})

server.requestTimeout = 120000
// 默认 keepAliveTimeout 只有 5 秒，移动端复用连接时容易在服务端单方面关闭后
// 收到 ECONNRESET（表现为 socket hang up）。这里放宽到 75 秒，headersTimeout 必须更大。
server.keepAliveTimeout = 75000
server.headersTimeout = 80000

async function main() {
  resetStateCache()
  await initialize()
  const initialPassword = config.adminPassword || 'lxgateway'
  const created = await ensureAdmin(initialPassword)
  if (created && config.adminPassword) {
    console.log('[auth] 已使用 ADMIN_PASSWORD 创建管理员 lxgateway，请登录后尽快修改密码')
  } else if (created) {
    console.log(`[auth] 已创建默认管理员：lxgateway / ${initialPassword}`)
    console.log('[auth] 请登录后立即在后台修改密码')
  } else {
    // 已有管理员时不允许通过环境变量覆盖密码，避免重启把用户密码重置回默认值。
    console.log('[auth] 管理员已存在；ADMIN_PASSWORD 仅在首次初始化时生效')
  }
  const sourceToken = await ensureSourceToken()
  startScheduler()
  setInterval(async () => {
    try {
      const runtimeConfig = await readRuntimeConfig()
      pruneRecords(runtimeConfig.maxRecordAgeDays, runtimeConfig.maxRecordRows)
      pruneUpdates(runtimeConfig.maxRecordAgeDays)
    } catch (error) {
      console.error('[records] 定期清理失败:', errorMessage(error))
    }
  }, 86400000).unref?.()
  server.listen(config.port, config.host, () => {
    void (async () => {
      try {
        const runtimeConfig = await readRuntimeConfig()
        const configuredOrigin = runtimeConfig.sourceOrigin || config.publicOrigin
        if (configuredOrigin) console.log(`[server] 对外地址已固定为 ${configuredOrigin}（后台运行配置可修改）`)
      } catch {
      }
    })()
    const hostText = config.host === '0.0.0.0' ? '0.0.0.0' : config.host
    const listenOrigin = config.publicOrigin || `http://${hostText === '0.0.0.0' ? '127.0.0.1' : hostText}:${config.port}`
    console.log(`[server] lxgateway listening on http://${hostText}:${config.port}`)
    if (sourceToken) console.log(`[server] 随机音源地址: ${listenOrigin}/${sourceToken}`)
    console.log(`[server] 随机解析接口: ${listenOrigin}/${sourceToken}/api/resolve`)
    console.log(`[server] 本机后台地址: ${listenOrigin}/admin`)
    if (config.host === '0.0.0.0') console.log(`[server] 局域网后台地址: http://<局域网IP>:${config.port}/admin`)
  })
}

let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[server] 收到 ${signal}，停止接收新连接并等待在途请求结束`)
    const forceTimer = setTimeout(() => process.exit(0), 10000)
    forceTimer.unref?.()
    server.close(error => {
      clearTimeout(forceTimer)
      if (error) console.error('[server] 关闭服务失败:', error)
      process.exit(0)
    })
  })
}

main().catch(error => {
  console.error('[server] 启动失败:', error)
  process.exit(1)
})
