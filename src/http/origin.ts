import type { IncomingMessage } from 'node:http'
import { config } from '../config/index.js'

const headerValue = (value: string | string[] | undefined): string => {
  const raw = Array.isArray(value) ? value[0] : value
  return String(raw ?? '').split(',')[0].trim()
}

const isTrustedProxy = (): boolean => /(^|,)\s*(1|true|yes|always)\s*(,|$)/i.test(config.trustProxy)

function requestHeader(req: IncomingMessage, name: string): string {
  const value = req.headers[name]
  return headerValue(Array.isArray(value) ? value : value)
}

function refererOrigin(req: IncomingMessage, url: URL): { protocol: string; host: string } | null {
  for (const value of [requestHeader(req, 'referer'), url.searchParams.get('origin'), url.searchParams.get('baseUrl')]) {
    if (!value) continue
    try {
      const parsed = new URL(value)
      if (parsed.host) return { protocol: parsed.protocol.replace(/:$/, ''), host: parsed.host }
    } catch {}
  }
  return null
}

export function requestOrigin(req: IncomingMessage, url?: URL): string {
  if (config.publicOrigin) return config.publicOrigin

  const forwardedProto = headerValue(req.headers['x-forwarded-proto'])
  const forwardedHost = headerValue(req.headers['x-forwarded-host'])
  const requestUrl = url ?? new URL(req.url ?? '/', `http://${headerValue(req.headers.host) || 'localhost'}`)
  const directHost = requestHeader(req, 'host')
  const external = refererOrigin(req, requestUrl)
  const fallbackHost = external?.host || forwardedHost || directHost || `127.0.0.1:${config.port}`
  const fallbackProtocol = isTrustedProxy()
    ? ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : requestUrl.protocol.replace(/:$/, ''))
    : (external?.protocol || forwardedProto || ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : requestUrl.protocol.replace(/:$/, '')))

  if (isTrustedProxy()) {
    return `${forwardedProto || fallbackProtocol}://${forwardedHost || fallbackHost}`
  }

  return `${fallbackProtocol}://${fallbackHost}`
}
