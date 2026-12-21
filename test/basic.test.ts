import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { inspectScript, callScript } from '../src/lx/runtime.js'
import { buildProxyScript, buildObfuscatedProxyScript } from '../src/gateway/proxy-script.js'
import { decodeZipName } from '../src/lx/updater.js'
import { normalizeGithubApiUrl } from '../src/config/index.js'
import iconv from 'iconv-lite'

const root = path.dirname(fileURLToPath(import.meta.url))
const fixture = (name: string): Promise<string> => fs.readFile(path.join(root, 'fixtures', name), 'utf8')

test('inspectScript extracts inited metadata', async () => {
  const info = await inspectScript(await fixture('success.js'), { name: 'Fixture' })
  const kw = info.platforms.kw
  assert.ok(kw)
  assert.equal(kw.name, 'Fixture Success')
  assert.deepEqual([...kw.qualitys], ['128k', '320k', 'flac', 'flac24bit'])
})

test('inspectScript waits for an asynchronous inited event', async () => {
  const info = await inspectScript(await fixture('async-init.js'), { name: 'Async' })
  assert.equal(info.platforms.kw?.name, 'Async Fixture')
})

test('GitHub API URL accepts the legacy owner/repo form and normalizes it', () => {
  assert.equal(
    normalizeGithubApiUrl('https://api.github.com/guoyue2010/lxmusic-'),
    'https://api.github.com/repos/guoyue2010/lxmusic-',
  )
  assert.equal(
    normalizeGithubApiUrl('guoyue2010/lxmusic-'),
    'https://api.github.com/repos/guoyue2010/lxmusic-',
  )
})

test('callScript resolves music url and rejects failure', async () => {
  const success = await callScript({
    code: await fixture('success.js'),
    meta: { name: 'Fixture Success' },
    source: 'kw',
    action: 'musicUrl',
    info: { type: '128k', musicInfo: { songmid: 'abc' } },
  })
  assert.equal(success.result, 'https://example.com/abc.mp3')
  await assert.rejects(callScript({
    code: await fixture('failing.js'),
    meta: { name: 'Fixture Failing' },
    source: 'kw',
    action: 'musicUrl',
    info: { type: '128k', musicInfo: { songmid: 'abc' } },
  }))
})

test('proxy script declares fixed platforms and forwards resolve request', async () => {
  const script = buildProxyScript('http://localhost:3000', { resolveUrl: 'http://localhost:3000/random-token/api/resolve' })
  assert.match(script, /@name LX 音源聚合网关/)
  assert.match(script, /@author jiangbkvir/)
  assert.match(script, /const \{ EVENT_NAMES, request, on, send \} = globalThis\.lx/)
  assert.match(script, /http:\/\/localhost:3000\/random-token\/api\/resolve/)
  type ResolveRequest = { source: string; action: string; info: unknown }
  type InitedPayload = { sources: Record<string, { name: string }> }
  let requestHandler: ((request: ResolveRequest) => Promise<string>) | null = null
  let inited: InitedPayload | null = null
  const captured: Array<{ url: string; options: unknown }> = []
  const lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    on(name: string, handler: (request: ResolveRequest) => Promise<string>) { if (name === 'request') requestHandler = handler },
    send(name: string, data: InitedPayload) { if (name === 'inited') inited = data },
    request(url: string, options: unknown, callback: (error: Error | null, response: { statusCode: number; body: string }) => void) {
      captured.push({ url, options })
      callback(null, { statusCode: 200, body: JSON.stringify({ code: 0, url: 'https://example.com/ok.mp3' }) })
    },
  }
  const sandbox = { globalThis: { lx }, lx }
  sandbox.globalThis = sandbox
  vm.runInNewContext(script, sandbox)
  assert.ok(inited)
  const initialized = inited as InitedPayload
  assert.ok(initialized.sources.kw)
  assert.equal(initialized.sources.local, undefined)
  assert.ok(requestHandler)
  const handler = requestHandler as (request: ResolveRequest) => Promise<string>
  const result = await handler({ source: 'kw', action: 'musicUrl', info: { type: '128k', musicInfo: { songmid: 'x' } } })
  assert.equal(result, 'https://example.com/ok.mp3')
  assert.equal(captured[0].url, 'http://localhost:3000/random-token/api/resolve')
  const obfuscated = buildObfuscatedProxyScript('http://localhost:3000', { resolveUrl: 'http://localhost:3000/random-token/api/resolve', obfuscate: true })
  assert.match(obfuscated, /@homepage https:\/\/github\.com\/jiangbkvir\/lxgateway/)
  assert.doesNotMatch(obfuscated, /@homepage http:\/\/localhost:3000/)
  assert.doesNotMatch(obfuscated, /const GATEWAY_URL = "http:\/\/localhost:3000\/random-token\/api\/resolve"/)
  assert.match(obfuscated, /EVENT_NAMES|globalThis/)
})

test('zip entry names are decoded from raw UTF-8 or GBK bytes', async () => {
  const utf8 = Buffer.from('V261208/一般/stellarwave.js', 'utf8')
  assert.equal(decodeZipName(utf8, false), 'V261208/一般/stellarwave.js')
  const gbk = iconv.encode('V261208/优质/音源.js', 'gbk')
  assert.equal(decodeZipName(gbk, false), 'V261208/优质/音源.js')
})

test('proxy script forwards lyric and pic actions', async () => {
  const script = buildProxyScript('http://localhost:3000', { resolveUrl: 'http://localhost:3000/random-token/api/resolve' })
  type ResolveRequest = { source: string; action: string; info: unknown }
  type Handler = (request: ResolveRequest) => Promise<unknown>
  type Inited = { sources: Record<string, { actions: string[] }> }
  let handler: Handler | null = null
  let inited: Inited | null = null
  const lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    on(name: string, next: Handler) { if (name === 'request') handler = next },
    send(name: string, data: Inited) { if (name === 'inited') inited = data },
    request(_url: string, options: { body: string }, callback: (error: Error | null, response: { statusCode: number; body: string }) => void) {
      const body = JSON.parse(options.body) as { action: string }
      const payload = body.action === 'lyric'
        ? { code: 0, lyric: '[00:01.00]test', tlyric: 'translation' }
        : body.action === 'pic'
          ? { code: 0, url: 'https://example.com/cover.jpg' }
          : { code: 0, url: 'https://example.com/song.mp3' }
      callback(null, { statusCode: 200, body: JSON.stringify(payload) })
    },
  }
  const sandbox = { globalThis: { lx }, lx }
  sandbox.globalThis = sandbox
  vm.runInNewContext(script, sandbox)
  assert.ok(handler)
  assert.ok(inited)
  const initialized = inited as Inited
  assert.ok(initialized.sources.kw.actions.includes('lyric'))
  assert.ok(initialized.sources.kw.actions.includes('pic'))
  const run = handler as Handler
  const lyric = await run({ source: 'kw', action: 'lyric', info: {} }) as Record<string, unknown>
  assert.deepEqual(JSON.parse(JSON.stringify(lyric)), {
    lyric: '[00:01.00]test',
    tlyric: 'translation',
    rlyric: null,
    lxlyric: null,
  })
  assert.equal(await run({ source: 'kw', action: 'pic', info: {} }), 'https://example.com/cover.jpg')
})

test('proxy script follows the real script origin instead of the configured protocol', async () => {
  const { buildProxyScript } = await import('../src/gateway/proxy-script.js')
  const script = buildProxyScript('https://gateway.example.com:8888', {
    resolveUrl: 'https://gateway.example.com:8888/token/api/resolve',
  })
  let capturedUrl = ''
  let handler: ((request: unknown) => Promise<string>) | null = null
  const lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    on(name: string, fn: (request: unknown) => Promise<string>) { if (name === 'request') handler = fn },
    send() {},
    request(url: string, _options: unknown, callback: (error: Error | null, response: { statusCode: number; body: string }) => void) {
      capturedUrl = url
      callback(null, { statusCode: 200, body: JSON.stringify({ code: 0, url: '//cdn.example.com/song.mp3' }) })
    },
  }
  const document = { currentScript: { src: 'http://gateway.example.com:9530/token' } }
  const location = { href: 'http://gateway.example.com:9530/token' }
  const sandbox = { globalThis: { lx, document, location }, lx, document, location, URL }
  sandbox.globalThis = sandbox
  vm.runInNewContext(script, sandbox)
  assert.ok(handler)
  const result = await (handler as (request: unknown) => Promise<string>)({ source: 'kw', action: 'musicUrl', info: {} })
  assert.equal(capturedUrl, 'http://gateway.example.com:9530/token/api/resolve')
  assert.equal(result, 'http://cdn.example.com/song.mp3')
})

test('proxy script keeps the gateway url when running inside another web app', async () => {
  const { buildProxyScript } = await import('../src/gateway/proxy-script.js')
  const script = buildProxyScript('https://gateway.example.com:8888', {
    resolveUrl: 'https://gateway.example.com:8888/token/api/resolve',
  })
  let capturedUrl = ''
  let handler: ((request: unknown) => Promise<string>) | null = null
  const lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    on(name: string, fn: (request: unknown) => Promise<string>) { if (name === 'request') handler = fn },
    send() {},
    request(url: string, _options: unknown, callback: (error: Error | null, response: { statusCode: number; body: string }) => void) {
      capturedUrl = url
      callback(null, { statusCode: 200, body: JSON.stringify({ code: 0, url: 'https://cdn.example.com/song.mp3' }) })
    },
  }
  const location = { href: 'https://lx.example.com:8888/#view=search' }
  const sandbox = { globalThis: { lx, location }, lx, location, URL }
  sandbox.globalThis = sandbox
  vm.runInNewContext(script, sandbox)
  assert.ok(handler)
  await (handler as (request: unknown) => Promise<string>)({ source: 'kw', action: 'musicUrl', info: {} })
  assert.equal(capturedUrl, 'https://gateway.example.com:8888/token/api/resolve')
})

test('proxy script uses the configured source name', async () => {
  const { buildProxyScript, buildObfuscatedProxyScript } = await import('../src/gateway/proxy-script.js')
  const resolveUrl = 'https://gateway.example.com/token/api/resolve'
  const plain = buildProxyScript('https://gateway.example.com', { resolveUrl, name: '家中网关' })
  assert.match(plain, /@name 家中网关/)
  const obfuscated = buildObfuscatedProxyScript('https://gateway.example.com', { resolveUrl, name: '公司网关', obfuscate: true })
  assert.match(obfuscated, /@name 公司网关/)
  assert.doesNotMatch(obfuscated, /@name LX 音源聚合网关/)
})
