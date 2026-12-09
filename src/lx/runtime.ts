import vm from 'node:vm'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { config } from '../config/index.js'
import { getCompiledScript } from '../gateway/script-cache.js'
import type { Platform, SourcePlatformInfo } from '../types.js'

const inflate = promisify(zlib.inflate)
const deflate = promisify(zlib.deflate)

const EVENT_NAMES = Object.freeze({
  inited: 'inited',
  request: 'request',
  updateAlert: 'updateAlert',
} as const)

export interface ScriptMeta {
  name?: string
  description?: string
  version?: string
  author?: string
  homepage?: string
  file?: string
}

export interface InitedPayload {
  sources?: Record<string, {
    name?: string
    actions?: unknown[]
    qualitys?: unknown[]
  }>
  [key: string]: unknown
}

export interface ScriptInspection extends ScriptMeta {
  platforms: Partial<Record<Platform, SourcePlatformInfo>>
  updateAlert: unknown
}

interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  form?: Record<string, string | number | boolean | null | undefined>
  formData?: Record<string, string | number | boolean | null | undefined>
  timeout?: number
}

interface SourceResponse {
  statusCode: number
  statusMessage: string
  headers: Record<string, string>
  body: unknown
  rawBody?: string
}

type RequestCallback = (error: Error | null, response?: SourceResponse) => void
type RequestHandler = (payload: { source: Platform; action: string; info: unknown }) => unknown

function parseHeadersAndInfo(code: string): Record<string, string> {
  const info: Record<string, string> = {}
  const header = /^\s*\/\*[\s\S]*?\*\//.exec(code)?.[0] ?? ''
  for (const line of header.split(/\r?\n/)) {
    const match = /^\s*\*?\s*@(\w+)\s+(.+)$/.exec(line)
    if (match?.[1] && match[2] && !(match[1] in info)) info[match[1]] = match[2].trim()
  }
  return info
}

function normalizeBody(options: RequestOptions): BodyInit | undefined {
  if (options.form) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(options.form)) {
      if (value != null) params.append(key, String(value))
    }
    return params.toString()
  }
  return options.body == null
    ? undefined
    : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
}

function createRequestGroup() {
  const controllers = new Set<AbortController>()
  const create = (url: string, options: RequestOptions | RequestCallback = {}, callback?: RequestCallback): (() => void) => {
    if (typeof options === 'function') {
      callback = options
      options = {}
    }
    const requestOptions = options
    let done = false
    const controller = new AbortController()
    const finish = (error: Error | null, response?: SourceResponse): void => {
      if (done) return
      done = true
      controllers.delete(controller)
      clearTimeout(timeout)
      callback?.(error ?? null, response ?? { statusCode: 0, statusMessage: '', headers: {}, body: '' })
    }
    const timeout = setTimeout(() => {
      controller.abort()
      finish(new Error('source request timeout'))
    }, requestOptions.timeout || config.requestTimeoutMs)
    const headers: Record<string, string> = { ...(requestOptions.headers ?? {}) }
    let body = normalizeBody(requestOptions)
    if (requestOptions.form && !Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    if (requestOptions.formData && typeof FormData !== 'undefined' && !Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) {
      const formData = new FormData()
      for (const [key, value] of Object.entries(requestOptions.formData)) {
        if (value != null) formData.append(key, String(value))
      }
      body = formData
    }
    controllers.add(controller)
    fetch(url, {
      method: requestOptions.method ?? (body ? 'POST' : 'GET'),
      headers,
      body,
      signal: controller.signal,
      redirect: 'follow',
    }).then(async response => {
      const text = await response.text()
      let parsed: unknown = text
      const contentType = response.headers.get('content-type') ?? ''
      if (/json/i.test(contentType)) {
        try { parsed = JSON.parse(text) } catch {}
      }
      finish(null, {
        statusCode: response.status,
        statusMessage: response.statusText,
        headers: Object.fromEntries(response.headers),
        body: parsed,
        rawBody: text,
      })
    }).catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))))
    return () => {
      clearTimeout(timeout)
      controller.abort()
      controllers.delete(controller)
    }
  }
  return {
    create,
    abort(): void {
      for (const controller of controllers) controller.abort()
      controllers.clear()
    },
  }
}

function createCrypto() {
  const toBuffer = (value: string | Buffer | Uint8Array | null | undefined): Buffer => {
    if (Buffer.isBuffer(value)) return value
    if (value instanceof Uint8Array) return Buffer.from(value)
    return Buffer.from(String(value ?? ''), 'utf8')
  }
  const fitLength = (value: Buffer, length: number): Buffer => {
    if (value.length === length) return value
    if (value.length > length) return value.subarray(0, length)
    return Buffer.concat([value, Buffer.alloc(length - value.length)])
  }
  const parseAesMode = (mode: unknown, keyLength: number): { bits: 128 | 192 | 256; mode: string } => {
    const raw = String(mode ?? '').trim().toLowerCase()
    const matched = /(?:aes[-_]?)?(128|192|256)[-_]?(cbc|ecb|ctr|ofb|cfb)/.exec(raw)
    const modeName = matched?.[2] ?? (/ecb/.test(raw) ? 'ecb' : /ctr/.test(raw) ? 'ctr' : /ofb/.test(raw) ? 'ofb' : /cfb/.test(raw) ? 'cfb' : 'cbc')
    const bits = matched?.[1]
      ? Number(matched[1]) as 128 | 192 | 256
      : keyLength >= 32 ? 256 : keyLength >= 24 ? 192 : 128
    return { bits, mode: modeName }
  }
  return {
    md5: (value: string | Buffer): string => crypto.createHash('md5').update(value).digest('hex'),
    randomBytes: (size: number): string => crypto.randomBytes(size).toString('hex'),
    sha256: (value: string | Buffer): string => crypto.createHash('sha256').update(value).digest('hex'),
    // LX 音源脚本按同步函数调用它（例如 buf2hex(aesEncrypt(...))），不能返回 Promise。
    aesEncrypt: (buffer: string | Buffer, mode: string, key: string | Buffer, iv?: string | Buffer): Buffer => {
      const keyBuffer = toBuffer(key)
      const parsed = parseAesMode(mode, keyBuffer.length)
      const algorithm = `aes-${parsed.bits}-${parsed.mode}`
      const keyBufferFinal = fitLength(keyBuffer, parsed.bits / 8)
      const ivBuffer = toBuffer(iv)
      const ivFinal = parsed.mode === 'ecb' ? null : fitLength(ivBuffer, 16)
      const cipher = crypto.createCipheriv(algorithm, keyBufferFinal, ivFinal)
      return Buffer.concat([cipher.update(toBuffer(buffer)), cipher.final()])
    },
    rsaEncrypt: (buffer: string | Buffer, key: string): Buffer => {
      const raw = String(key ?? '').trim()
      let pem = /-----BEGIN/.test(raw) ? raw : ''
      if (!pem && raw) {
        const decoded = Buffer.from(raw, 'base64')
        const asText = decoded.toString('utf8')
        if (/-----BEGIN/.test(asText)) pem = asText
        else if (decoded.length && decoded.length % 2 === 0 && decoded[0] === 0x30) {
          try {
            return crypto.publicEncrypt({
              key: decoded,
              format: 'der',
              type: 'spki',
              padding: crypto.constants.RSA_PKCS1_PADDING,
            }, toBuffer(buffer))
          } catch {}
        }
      }
      if (!pem) {
        const body = raw.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')
        pem = `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`
      }
      return crypto.publicEncrypt({
        key: pem,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      }, toBuffer(buffer))
    },
  }
}

interface ScriptContext {
  sandbox: Record<string, unknown>
  getRequestHandler: () => RequestHandler | null
  getInited: () => InitedPayload | null
  waitForInited: (timeoutMs: number) => Promise<InitedPayload | null>
  getUpdateAlert: () => unknown
  abortRequests: () => void
}

function createContext(code: string, meta: ScriptMeta): ScriptContext {
  let requestHandler: RequestHandler | null = null
  let initedPayload: InitedPayload | null = null
  let updateAlert: unknown = null
  const initedWaiters = new Set<(payload: InitedPayload | null) => void>()
  const notifyInited = (payload: InitedPayload): void => {
    initedPayload = payload
    for (const resolve of initedWaiters) resolve(payload)
    initedWaiters.clear()
  }
  const requestGroup = createRequestGroup()
  const lx = {
    version: '2.11.0',
    env: 'desktop',
    currentScriptInfo: { ...meta, rawScript: code },
    EVENT_NAMES,
    on(eventName: string, handler: RequestHandler): void {
      if (eventName === EVENT_NAMES.request) requestHandler = handler
    },
    send(eventName: string, data: unknown): void {
      if (eventName === EVENT_NAMES.inited) notifyInited(data as InitedPayload)
      if (eventName === EVENT_NAMES.updateAlert) updateAlert = data
    },
    request(...args: [string, RequestOptions?, RequestCallback?]): () => void {
      return requestGroup.create(...args)
    },
    utils: {
      buffer: {
        from: (...args: Parameters<typeof Buffer.from>): Buffer => Buffer.from(...args),
        bufToString: (buffer: Buffer, format?: BufferEncoding): string => Buffer.from(buffer).toString(format ?? 'utf8'),
      },
      crypto: createCrypto(),
      zlib: {
        inflate: (buffer: Buffer): Promise<Buffer> => inflate(Buffer.from(buffer)),
        deflate: (buffer: Buffer): Promise<Buffer> => deflate(Buffer.from(buffer)),
      },
    },
  }
  const sandbox: Record<string, unknown> = {
    lx,
    console: { log() {}, warn() {}, error() {}, debug() {}, info() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    queueMicrotask,
    Promise,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Uint8Array,
    Int8Array,
    Uint16Array,
    ArrayBuffer,
    DataView,
    crypto: globalThis.crypto,
    fetch: (url: string, options?: RequestInit) => fetch(url, {
      ...options,
      signal: options?.signal ?? AbortSignal.timeout(config.requestTimeoutMs),
    }),
    document: { currentScript: { textContent: code, src: '' }, title: '' },
    navigator: { userAgent: 'Mozilla/5.0 LXGateway/1.0' },
  }
  sandbox.globalThis = sandbox
  sandbox.window = sandbox
  return {
    sandbox,
    getRequestHandler: () => requestHandler,
    getInited: () => initedPayload,
    waitForInited(timeoutMs: number): Promise<InitedPayload | null> {
      if (initedPayload) return Promise.resolve(initedPayload)
      return new Promise(resolve => {
        let timer: ReturnType<typeof setTimeout> | null = null
        const finish = (payload: InitedPayload | null): void => {
          if (timer) clearTimeout(timer)
          initedWaiters.delete(finish)
          resolve(payload)
        }
        initedWaiters.add(finish)
        timer = setTimeout(() => finish(initedPayload), Math.max(0, timeoutMs))
      })
    },
    getUpdateAlert: () => updateAlert,
    abortRequests: () => requestGroup.abort(),
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export async function inspectScript(code: string, meta: ScriptMeta = {}, options: { waitTimeoutMs?: number } = {}): Promise<ScriptInspection> {
  const context = createContext(code, {
    name: meta.name ?? '',
    description: meta.description ?? '',
    version: meta.version ?? '',
    author: meta.author ?? '',
    homepage: meta.homepage ?? '',
  })
  try {
    const compiled = getCompiledScript(code, meta.file ?? 'source.js')
    await withTimeout(Promise.resolve().then(() => compiled.runInNewContext(context.sandbox, {
      timeout: config.initTimeoutMs,
      displayErrors: false,
    })), config.initTimeoutMs + 500, 'script init')
    const payload = await context.waitForInited(options.waitTimeoutMs ?? config.initTimeoutMs)
    if (!payload?.sources) throw new Error('script did not emit inited event')
    const platforms: Partial<Record<Platform, SourcePlatformInfo>> = {}
    for (const [platform, info] of Object.entries(payload.sources)) {
      const platformInfo = info as { name?: unknown; actions?: unknown; qualitys?: unknown }
      platforms[platform as Platform] = {
        name: String(platformInfo.name ?? platform),
        actions: Array.isArray(platformInfo.actions) ? platformInfo.actions.filter((action): action is string => Boolean(action)) : [],
        qualitys: Array.isArray(platformInfo.qualitys) ? platformInfo.qualitys.filter((quality): quality is string => Boolean(quality)) : [],
      }
    }
    const headers = parseHeadersAndInfo(code)
    return {
      ...headers,
      name: headers.name ?? meta.name,
      description: headers.description ?? meta.description,
      version: headers.version ?? meta.version,
      author: headers.author ?? meta.author,
      homepage: headers.homepage ?? meta.homepage,
      platforms,
      updateAlert: context.getUpdateAlert(),
    }
  } finally {
    context.abortRequests()
  }
}

export interface CallScriptOptions {
  code: string
  meta: ScriptMeta
  source: Platform
  action: string
  info: unknown
  timeoutMs?: number
  signal?: AbortSignal
}

export async function callScript({
  code,
  meta,
  source,
  action,
  info,
  timeoutMs = config.requestTimeoutMs,
  signal,
}: CallScriptOptions): Promise<{ result: unknown; updateAlert: unknown; abort: () => void }> {
  const context = createContext(code, meta)
  const onAbort = (): void => context.abortRequests()
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal?.aborted) throw signal.reason ?? new Error('source resolve aborted')
    const compiled = getCompiledScript(code, meta.file ?? 'source.js')
    await withTimeout(Promise.resolve().then(() => compiled.runInNewContext(context.sandbox, {
      timeout: config.initTimeoutMs,
      displayErrors: false,
    })), config.initTimeoutMs + 500, 'script init')
    // 很多音源在初始化阶段要拉取远程配置；1.5 秒经常不够，会把可用音源误判为未注册。
    // 初始化超时本身仍由 requestTimeoutMs 兜底，这里最多等待 5 秒。
    await context.waitForInited(Math.min(5000, config.initTimeoutMs))
    if (signal?.aborted) throw signal.reason ?? new Error('source resolve aborted')
    const handler = context.getRequestHandler()
    if (typeof handler !== 'function') throw new Error('request handler not registered')
    const abortPromise = signal
      ? new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason ?? new Error('source resolve aborted')), { once: true }))
      : null
    const task = withTimeout(Promise.resolve().then(() => handler.call(context.sandbox, { source, action, info })), timeoutMs, 'source resolve')
    const result = abortPromise ? await Promise.race([task, abortPromise]) : await task
    return { result, updateAlert: context.getUpdateAlert(), abort: () => context.abortRequests() }
  } finally {
    context.abortRequests()
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

export { EVENT_NAMES }
