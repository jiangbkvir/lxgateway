import type { IncomingMessage } from 'node:http'
import { config } from '../config/index.js'
import { readRuntimeConfig, updateRuntimeConfig } from '../store/index.js'

const headerValue = (value: string | string[] | undefined): string => {
  const raw = Array.isArray(value) ? value[0] : value
  return String(raw ?? '').split(',')[0].trim()
}

function requestHeader(req: IncomingMessage, name: string): string {
  const value = req.headers[name]
  return headerValue(Array.isArray(value) ? value : value)
}

function portFromForwardedHost(value: string): string {
  if (!value) return ''
  try {
    return new URL(`http://${value}`).port
  } catch {
    return ''
  }
}

function forwardedPort(req: IncomingMessage): string {
  return headerValue(req.headers['x-forwarded-port']) ||
    portFromForwardedHost(headerValue(req.headers['x-forwarded-host'])) ||
    portFromForwardedHost(headerValue(req.headers['forwarded']))
}

type WebOrigin = { protocol: string; host: string; hostname: string; port: string }

function parseOrigin(value: string | null | undefined): WebOrigin | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    const protocol = parsed.protocol.replace(/:$/, '')
    if ((protocol !== 'http' && protocol !== 'https') || !parsed.host) return null
    return { protocol, host: parsed.host, hostname: hostnameOf(parsed.host), port: parsed.port }
  } catch {
    return null
  }
}

function explicitOrigin(url: URL): WebOrigin | null {
  return parseOrigin(url.searchParams.get('origin')) || parseOrigin(url.searchParams.get('baseUrl'))
}

function hostWithPort(host: string, port: string): string {
  if (!port || !host) return host
  try {
    const parsed = new URL(`http://${host}`)
    return `${parsed.hostname}:${port}`
  } catch {
    return host
  }
}

function hostnameOf(host: string): string {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return host.toLowerCase()
  }
}

// 容器内或本机回环地址对浏览器/手机没有意义，此时才回退到手动配置或 Referer。
function isInternalHost(host: string): boolean {
  const name = hostnameOf(host)
  if (!name) return true
  if (name === 'localhost' || name === '0.0.0.0' || name === '::1' || name === 'host.docker.internal') return true
  if (name.endsWith('.local') || name.endsWith('.internal')) return true
  if (/^127\./.test(name)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(name)) return true
  return false
}

function isPrivateHostname(name: string): boolean {
  if (isInternalHost(name)) return true
  if (/^10\./.test(name)) return true
  if (/^192\.168\./.test(name)) return true
  if (/^169\.254\./.test(name)) return true
  if (/^(fc|fd)[0-9a-f]{2}:/.test(name)) return true
  if (/^fe80:/.test(name)) return true
  return false
}

// 局域网地址要排除容器内网、回环和链路本地地址，只保留其他设备真正能访问的地址。
function isLanHostname(name: string): boolean {
  if (!isPrivateHostname(name) || isInternalHost(name)) return false
  if (/^169\.254\./.test(name) || /^fe80:/.test(name)) return false
  return true
}

function sameHostPortHint(req: IncomingMessage, hostname: string): WebOrigin | null {
  for (const name of ['referer', 'origin']) {
    const hint = parseOrigin(requestHeader(req, name))
    if (hint && hint.hostname === hostname && hint.port) return hint
  }
  return null
}

export async function requestOrigin(req: IncomingMessage, url?: URL): Promise<string> {
  if (config.publicOrigin) return config.publicOrigin

  const forwardedProto = headerValue(req.headers['x-forwarded-proto'])
  const forwardedHost = headerValue(req.headers['x-forwarded-host'])
  const requestUrl = url ?? new URL(req.url ?? '/', `http://${requestHeader(req, 'host') || 'localhost'}`)
  const explicit = explicitOrigin(requestUrl)
  if (explicit) return `${explicit.protocol}://${explicit.host}`

  const directHost = requestHeader(req, 'host')
  const proxyPort = forwardedPort(req)
  const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted)
  const protocol = forwardedProto || (encrypted ? 'https' : requestUrl.protocol.replace(/:$/, ''))
  const forwarded = hostWithPort(forwardedHost, proxyPort)
  const direct = hostWithPort(directHost, proxyPort)
  let host = forwarded || direct

  if (forwarded && direct) {
    const forwardedOrigin = parseOrigin(`http://${forwarded}`)
    const directOrigin = parseOrigin(`http://${direct}`)
    if (forwardedOrigin && directOrigin && !forwardedOrigin.port && directOrigin.port &&
      forwardedOrigin.hostname === directOrigin.hostname) {
      host = hostWithPort(forwarded, directOrigin.port)
    }
  }

  const runtimeConfig = await readRuntimeConfig()
  const saved = parseOrigin(runtimeConfig.sourceOrigin)

  // 正常对外访问时始终以当前请求的 Host/反代头为准，避免数据库里过期的地址覆盖动态地址。
  if (host && !isInternalHost(host)) {
    const candidate = parseOrigin(`${protocol}://${host}`)
    if (candidate) {
      if (!candidate.port) {
        // 反向代理常把 Host 里的端口去掉，此时从同主机的 Referer/Origin 或已记录地址补回端口。
        const hint = sameHostPortHint(req, candidate.hostname)
        if (hint) return `${protocol}://${hostWithPort(host, hint.port)}`
        if (saved && saved.hostname === candidate.hostname && saved.port) {
          return `${protocol}://${hostWithPort(host, saved.port)}`
        }
      }
      return `${protocol}://${candidate.host}`
    }
  }

  if (saved) return `${saved.protocol}://${saved.host}`

  const referer = parseOrigin(requestHeader(req, 'referer'))
  if (referer) return `${referer.protocol}://${referer.host}`

  if (host) {
    return `${protocol}://${host}`
  }

  return `${protocol}://127.0.0.1:${config.port}`
}

export async function rememberRequestOrigin(req: IncomingMessage, url?: URL): Promise<string> {
  const origin = await requestOrigin(req, url)
  const parsed = parseOrigin(origin)
  if (!parsed || !parsed.port) return origin

  const runtimeConfig = await readRuntimeConfig()
  if (isLanHostname(parsed.hostname)) {
    if (runtimeConfig.lanOrigin !== origin) {
      await updateRuntimeConfig(draft => {
        draft.lanOrigin = origin
      })
    }
    return origin
  }
  if (isPrivateHostname(parsed.hostname)) return origin
  if (runtimeConfig.sourceOrigin === origin) return origin
  const saved = parseOrigin(runtimeConfig.sourceOrigin)
  if (saved && saved.hostname !== parsed.hostname && !isPrivateHostname(saved.hostname)) return origin
  await updateRuntimeConfig(draft => {
    draft.sourceOrigin = origin
  })
  return origin
}
