import { platformOrder, standardQualitys, platformLabels, PROJECT_AUTHOR, runtimeDefaults } from '../config/index.js'
import JavaScriptObfuscator from 'javascript-obfuscator'
interface ProxyScriptOptions {
  resolveUrl?: string
  obfuscate?: boolean
  name?: string
}

function normalizeSourceName(value: unknown): string {
  const name = String(value ?? '').replace(/[\r\n\t]/g, ' ').replace(/\*\//g, '* /').trim().slice(0, 80)
  return name || runtimeDefaults.sourceName
}

function buildHeader(name: string, origin: string): string {
  return `/**
 * @name ${normalizeSourceName(name)}
 * @description 固定源地址，服务端自动维护与切换上游音源
 * @version 1.0.0
 * @author ${PROJECT_AUTHOR}
 * @homepage ${origin}
 */
`
}

function routePathOf(resolveUrl: string): string {
  try {
    return new URL(resolveUrl).pathname.replace(/\/api\/resolve$/, '') || '/'
  } catch {
    return ''
  }
}

function buildBody(baseUrl: string, options: ProxyScriptOptions = {}): string {
  const origin = baseUrl.replace(/\/$/, '')
  const resolveUrl = options.resolveUrl ?? `${origin}/api/resolve`
  const routePath = routePathOf(resolveUrl)
  const sources = Object.fromEntries(platformOrder.filter(platform => platform !== 'local').map(platform => [platform, {
    name: `聚合网关 · ${platformLabels[platform] ?? platform.toUpperCase()}`,
    type: 'music',
    actions: ['musicUrl', 'lyric', 'pic'],
    qualitys: standardQualitys,
  }]))
  return `
const { EVENT_NAMES, request, on, send } = globalThis.lx
const GATEWAY_URL = ${JSON.stringify(resolveUrl)}
const GATEWAY_ROUTE = ${JSON.stringify(routePath)}
const scriptUrlOrigin = (() => {
  try {
    const scriptUrl = globalThis.document?.currentScript?.src
    if (!scriptUrl) return ''
    const url = new URL(scriptUrl)
    return /^https?:$/.test(url.protocol) ? url.origin : ''
  } catch {
    return ''
  }
})()
const pageUrlOrigin = (() => {
  try {
    const pageUrl = globalThis.location?.href
    if (!pageUrl) return ''
    const url = new URL(pageUrl)
    if (!/^https?:$/.test(url.protocol)) return ''
    if (GATEWAY_ROUTE && url.pathname !== GATEWAY_ROUTE && !url.pathname.startsWith(GATEWAY_ROUTE + '/')) return ''
    return url.origin
  } catch {
    return ''
  }
})()
const scriptBaseUrl = scriptUrlOrigin || pageUrlOrigin || ${JSON.stringify(origin)}
const resolveGatewayUrl = () => {
  try {
    const base = new URL(scriptBaseUrl)
    if (!/^https?:$/.test(base.protocol)) return GATEWAY_URL
    const configured = new URL(${JSON.stringify(resolveUrl)})
    return new URL(configured.pathname + configured.search, base.origin).href
  } catch {
    return GATEWAY_URL
  }
}
const normalizeUrl = (value) => {
  if (typeof value !== 'string') return ''
  const url = value.trim()
  if (!url) return ''
  if (url.startsWith('//')) {
    try { return new URL(url, scriptBaseUrl || GATEWAY_URL).href } catch { return url }
  }
  return url
}
const SOURCES = ${JSON.stringify(sources, null, 2)}

const httpRequest = (url, options) => new Promise((resolve, reject) => {
  request(url, { ...options, timeout: options.timeout ?? 30000 }, (err, resp) => {
    if (err) return reject(err)
    if (!resp || (resp.statusCode && (resp.statusCode < 200 || resp.statusCode >= 300))) {
      return reject(new Error('网关请求失败：' + (resp?.statusCode ?? 'unknown')))
    }
    resolve(resp)
  })
})

on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (!['musicUrl', 'lyric', 'pic'].includes(action)) return Promise.reject(new Error('不支持的操作：' + action))
  if (!SOURCES[source]) return Promise.reject(new Error('不支持的平台：' + source))
  return httpRequest(resolveGatewayUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, action, info }),
  }).then(resp => {
    let body = resp.body ?? resp
    if (typeof body === 'string') {
      try { body = JSON.parse(body) } catch { throw new Error('网关返回格式错误') }
    }
    if (!body || body.code !== 0) {
      throw new Error(body?.message || '未找到可用播放地址')
    }
    if (action === 'musicUrl') {
      const url = normalizeUrl(body.url)
      if (!url) throw new Error(body.message || '未找到可用播放地址')
      return url
    }
    if (action === 'pic') {
      return normalizeUrl(body.url)
    }
    return {
      lyric: typeof body.lyric === 'string' ? body.lyric : '',
      tlyric: typeof body.tlyric === 'string' ? body.tlyric : null,
      rlyric: typeof body.rlyric === 'string' ? body.rlyric : null,
      lxlyric: typeof body.lxlyric === 'string' ? body.lxlyric : null,
    }
  })
})

send(EVENT_NAMES.inited, { sources: SOURCES, openDevTools: false })
`
}

export function buildProxyScript(baseUrl: string, options: ProxyScriptOptions = {}): string {
  const origin = baseUrl.replace(/\/$/, '')
  return `${buildHeader(options.name ?? runtimeDefaults.sourceName, origin)}${buildBody(origin, options)}`
}

const obfuscatedCache = new Map<string, string>()

export function buildObfuscatedProxyScript(baseUrl: string, options: ProxyScriptOptions = {}): string {
  const origin = baseUrl.replace(/\/$/, '')
  const resolveUrl = options.resolveUrl ?? `${origin}/api/resolve`
  const obfuscate = options.obfuscate !== false
  const name = normalizeSourceName(options.name ?? runtimeDefaults.sourceName)
  const cacheKey = `${name}|${origin}|${resolveUrl}|${obfuscate}`
  const cached = obfuscatedCache.get(cacheKey)
  if (cached) return cached
  if (!obfuscate) {
    const result = buildProxyScript(origin, { ...options, resolveUrl })
    const oldest = obfuscatedCache.keys().next().value
    if (obfuscatedCache.size >= 8 && oldest !== undefined) obfuscatedCache.delete(oldest)
    obfuscatedCache.set(cacheKey, result)
    return result
  }
  const code = `(function () {${buildBody(origin, { ...options, resolveUrl })}\n})()`
  const obfuscated = JavaScriptObfuscator.obfuscate(code, {
    compact: true,
    target: 'browser',
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    stringArray: true,
    stringArrayThreshold: 0.8,
    stringArrayEncoding: ['base64'],
    stringArrayRotate: true,
    stringArrayShuffle: true,
    splitStrings: true,
    splitStringsChunkLength: 8,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    selfDefending: false,
    simplify: true,
  }).getObfuscatedCode()
  const result = `${buildHeader(name, origin)}${obfuscated}`
  const oldest = obfuscatedCache.keys().next().value
  if (obfuscatedCache.size >= 8 && oldest !== undefined) obfuscatedCache.delete(oldest)
  obfuscatedCache.set(cacheKey, result)
  return result
}
