import type { IncomingMessage } from 'node:http'
import { config } from '../config/index.js'
import { readRuntimeConfig } from '../store/index.js'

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

type WebOrigin = { protocol: string; host: string }

function parseOrigin(value: string | null | undefined): WebOrigin | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    const protocol = parsed.protocol.replace(/:$/, '')
    if ((protocol !== 'http' && protocol !== 'https') || !parsed.host) return null
    return { protocol, host: parsed.host }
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
  const host = hostWithPort(forwardedHost || directHost || '', proxyPort)

  // 正常对外访问时始终以当前请求的 Host/反代头为准，避免数据库里过期的地址覆盖动态地址。
  if (host && !isInternalHost(host)) return `${protocol}://${host}`

  const runtimeConfig = await readRuntimeConfig()
  const saved = parseOrigin(runtimeConfig.sourceOrigin)
  if (saved) return `${saved.protocol}://${saved.host}`

  const referer = parseOrigin(requestHeader(req, 'referer'))
  if (referer) return `${referer.protocol}://${referer.host}`

  if (host) {
    return `${protocol}://${host}`
  }

  return `${protocol}://127.0.0.1:${config.port}`
}
