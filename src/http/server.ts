import http from 'node:http'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'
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
import { buildObfuscatedProxyScript } from '../gateway/proxy-script.js'
import { resolveMusicUrl } from '../gateway/resolver.js'
import { handleAdminApi } from './admin.js'
import { getSyncStatus, startScheduler } from '../lx/updater.js'
import { handleMediaProxy } from '../gateway/media-proxy.js'
import { asRecord, errorMessage, isPlatform, json, readBody } from './respond.js'
import { serveStatic, staticContentType } from './static.js'
import { clientAddress, rateLimit } from './rate-limit.js'

function requestOrigin(req: IncomingMessage, url: URL): string {
  if (config.publicOrigin) return config.publicOrigin
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim()
  const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim()
  const trusted = /(^|,)\s*(1|true|yes|always)\s*(,|$)/i.test(config.trustProxy)
  const protocol = forwardedProto || url.protocol.replace(/:$/, '')
  const host = forwardedHost || req.headers.host || `127.0.0.1:${config.port}`
  if (!trusted && (forwardedProto || forwardedHost)) {
    return `${url.protocol.replace(/:$/, '')}://${req.headers.host || `127.0.0.1:${config.port}`}`
  }
  return `${protocol}://${host}`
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const pathname = url.pathname
  try {
    if (pathname === '/healthz') return json(res, 200, { code: 0, status: 'ok', ...getSyncStatus() })

    const state = await readState()
    const sourceToken = state.sourceToken
    const tokenRoute = sourceToken ? `/${sourceToken}` : ''
    const isTokenRoute = sourceToken && pathname === tokenRoute
    const isLegacyRoute = pathname === '/source.js' && state.legacySourceRoute
    const origin = requestOrigin(req, url)
    if ((isTokenRoute || isLegacyRoute) && req.method === 'GET') {
      const resolveUrl = `${origin}${tokenRoute}/api/resolve`
      const script = buildObfuscatedProxyScript(origin, { resolveUrl })
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(script),
        'Cache-Control': 'no-cache',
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
      const limited = rateLimit(`resolve:${clientAddress(req)}`, 240, 60_000)
      if (!limited.allowed) {
        return json(res, 429, { code: 1, message: '请求过于频繁，请稍后再试' }, {
          'Retry-After': String(limited.retryAfter),
        })
      }
      const body = asRecord(JSON.parse(await readBody(req)))
      if (!isPlatform(body.source) || body.source === 'local' || body.action !== 'musicUrl') {
        return json(res, 400, { code: 1, message: '不支持的请求' })
      }
      const result = await resolveMusicUrl({
        source: body.source,
        action: String(body.action),
        info: asRecord(body.info),
        mediaBase: tokenRoute ? `${origin}${tokenRoute}/media` : null,
      })
      return json(res, result.code === 0 ? 200 : 502, result)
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
    return json(res, 500, { code: 1, message: errorMessage(error) })
  }
})

server.requestTimeout = 120000
server.headersTimeout = 125000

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
    const hostText = config.host === '0.0.0.0' ? '0.0.0.0' : config.host
    const listenOrigin = config.publicOrigin || `http://${hostText === '0.0.0.0' ? '127.0.0.1' : hostText}:${config.port}`
    console.log(`[server] lxgateway listening on http://${hostText}:${config.port}`)
    if (sourceToken) console.log(`[server] 随机音源地址: ${listenOrigin}/${sourceToken}`)
    console.log(`[server] 随机解析接口: ${listenOrigin}/${sourceToken}/api/resolve`)
    console.log(`[server] 本机后台地址: ${listenOrigin}/admin`)
    if (config.host === '0.0.0.0') console.log(`[server] 局域网后台地址: http://<局域网IP>:${config.port}/admin`)
    if (config.publicOrigin) console.log(`[server] 对外地址已固定为 ${config.publicOrigin}（请确认反代已正确传递该地址）`)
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
