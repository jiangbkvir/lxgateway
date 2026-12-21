import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { readDatabase, startServer, waitFor, login } from './helpers.js'

test('gateway script and admin overview use the external origin with port', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-origin-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password', TRUST_PROXY: 'true' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)

    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const externalOrigin = 'https://gateway.example.com:8888'
    const proxyHeaders = {
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'gateway.example.com:8888',
      'X-Forwarded-Port': '8888',
    }
    const sourceResponse = await fetch(`${baseUrl}/${token}`, {
      headers: {
        ...proxyHeaders,
      },
    })
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /@homepage https:\/\/github\.com\/jiangbkvir\/lxgateway/)

    const session = await login(baseUrl, 'test-password')
    const overviewResponse = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: {
        Cookie: session.cookie,
        ...proxyHeaders,
      },
    })
    assert.equal(overviewResponse.status, 200)
    const overview = await overviewResponse.json() as {
      sourceUrl?: string
      resolveUrl?: string
      config?: { sourceOrigin?: string }
    }
    assert.equal(overview.sourceUrl, `${externalOrigin}/${token}`)
    assert.equal(overview.resolveUrl, `${externalOrigin}/${token}/api/resolve`)
    assert.equal(overview.config?.sourceOrigin, externalOrigin)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('source script honors obfuscation setting and admin download endpoint', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-source-script-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, 'test-password')
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const plainResponse = await fetch(`${baseUrl}/api/admin/source-script`, { headers })
    assert.equal(plainResponse.status, 200)
    assert.match(plainResponse.headers.get('Content-Disposition') ?? '', /attachment; filename="lxgateway-.+\.js"/)
    const plainScript = await plainResponse.text()
    assert.match(plainScript, /const GATEWAY_URL = "/)

    const saveResponse = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ obfuscateSource: true }),
    })
    assert.equal(saveResponse.status, 200)

    const obfuscatedResponse = await fetch(`${baseUrl}/api/admin/source-script`, { headers })
    assert.equal(obfuscatedResponse.status, 200)
    const obfuscatedScript = await obfuscatedResponse.text()
    assert.match(obfuscatedScript, /@name LX 音源聚合网关/)
    assert.doesNotMatch(obfuscatedScript, /const GATEWAY_URL = "/)
    assert.match(obfuscatedScript, /function _0x/)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('saved source origin is used for generated gateway urls and survives route rotation', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-source-origin-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const { cookie, csrf } = await login(baseUrl, 'test-password')
    const headers = { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }
    const saveResponse = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ sourceOrigin: 'https://configured.example.com:8888' }),
    })
    assert.equal(saveResponse.status, 200)

    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const sourceResponse = await fetch(`${baseUrl}/${token}`)
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /@homepage https:\/\/github\.com\/jiangbkvir\/lxgateway/)
    assert.match(sourceScript, /const GATEWAY_URL = "https:\/\/configured\.example\.com:8888\/[^"]+\/api\/resolve"/)

    const rotateResponse = await fetch(`${baseUrl}/api/admin/source-route`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ legacySourceRoute: false }),
    })
    assert.equal(rotateResponse.status, 200)
    const nextDatabase = readDatabase(dataDir)
    const nextToken = nextDatabase.setting('sourceToken')
    nextDatabase.close()
    assert.ok(typeof nextToken === 'string' && nextToken && nextToken !== token)

    const nextScript = await (await fetch(`${baseUrl}/${nextToken}`)).text()
    assert.match(nextScript, /const GATEWAY_URL = "https:\/\/configured\.example\.com:8888\/[^"]+\/api\/resolve"/)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('public forwarded host wins over stale saved origin and referer', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-origin-dynamic-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const { cookie, csrf } = await login(baseUrl, 'test-password')
    const headers = { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }
    const saveResponse = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ sourceOrigin: 'http://192.168.1.119:3000', sourceName: '家中网关' }),
    })
    assert.equal(saveResponse.status, 200)

    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const sourceResponse = await fetch(`${baseUrl}/${token}`, {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'gateway.example.com:8888',
        Referer: 'https://lx.example.com:8888/#view=search',
      },
    })
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /@name 家中网关/)
    assert.match(sourceScript, /@homepage https:\/\/github\.com\/jiangbkvir\/lxgateway/)
    assert.match(sourceScript, /const GATEWAY_URL = "https:\/\/gateway\.example\.com:8888\/[^"]+\/api\/resolve"/)
    assert.doesNotMatch(sourceScript, /192\.168\.1\.119:3000/)
    assert.doesNotMatch(sourceScript, /lx\.example\.com/)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('gateway recovers the public port when the reverse proxy strips it', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-origin-port-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const { cookie, csrf } = await login(baseUrl, 'test-password')
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const overviewResponse = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: {
        Cookie: cookie,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'gateway.example.com',
        Referer: 'https://gateway.example.com:8888/admin/',
      },
    })
    assert.equal(overviewResponse.status, 200)
    const overview = await overviewResponse.json() as {
      sourceUrl?: string
      config?: { sourceOrigin?: string }
    }
    assert.equal(overview.sourceUrl, `https://gateway.example.com:8888/${token}`)
    assert.equal(overview.config?.sourceOrigin, 'https://gateway.example.com:8888')

    const learnedDatabase = readDatabase(dataDir)
    const runtime = learnedDatabase.setting('runtime') as { sourceOrigin?: string } | null
    learnedDatabase.close()
    assert.equal(runtime?.sourceOrigin, 'https://gateway.example.com:8888')

    const sourceResponse = await fetch(`${baseUrl}/${token}`, {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'gateway.example.com',
      },
    })
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /@homepage https:\/\/github\.com\/jiangbkvir\/lxgateway/)
    assert.match(sourceScript, /const GATEWAY_URL = "https:\/\/gateway\.example\.com:8888\/[^"]+\/api\/resolve"/)

    const otherResponse = await fetch(`${baseUrl}/${token}`, {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'other.example.com',
      },
    })
    assert.equal(otherResponse.status, 200)
    const otherScript = await otherResponse.text()
    assert.match(otherScript, /const GATEWAY_URL = "https:\/\/other\.example\.com\/[^"]+\/api\/resolve"/)
    assert.doesNotMatch(otherScript, /gateway\.example\.com:8888/)

    const manualSave = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceOrigin: 'https://manual.example.com:9443' }),
    })
    assert.equal(manualSave.status, 200)
    const nextOverview = await (await fetch(`${baseUrl}/api/admin/overview`, {
      headers: {
        Cookie: cookie,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'gateway.example.com',
        Referer: 'https://gateway.example.com:8888/admin/',
      },
    })).json() as { config?: { sourceOrigin?: string } }
    assert.equal(nextOverview.config?.sourceOrigin, 'https://manual.example.com:9443')
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('admin overview records a LAN origin without overwriting the public origin', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-origin-lan-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const { cookie, csrf } = await login(baseUrl, 'test-password')
    const headers = { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(typeof token === 'string' && token)

    const lanOrigin = 'http://192.168.1.119:9530'
    const lanOverview = await (await fetch(`${baseUrl}/api/admin/overview`, {
      headers: {
        Cookie: cookie,
        'X-Forwarded-Proto': 'http',
        'X-Forwarded-Host': '192.168.1.119',
        'X-Forwarded-Port': '9530',
      },
    })).json() as {
      lanOrigin?: string
      lanSourceUrl?: string
      lanResolveUrl?: string
      config?: { lanOrigin?: string }
    }
    assert.equal(lanOverview.lanOrigin, lanOrigin)
    assert.equal(lanOverview.config?.lanOrigin, lanOrigin)
    assert.equal(lanOverview.lanSourceUrl, `${lanOrigin}/${token}`)
    assert.equal(lanOverview.lanResolveUrl, `${lanOrigin}/${token}/api/resolve`)

    const publicOrigin = 'https://gateway.example.com:8888'
    const publicOverview = await (await fetch(`${baseUrl}/api/admin/overview`, {
      headers: {
        Cookie: cookie,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'gateway.example.com:8888',
      },
    })).json() as {
      sourceUrl?: string
      lanOrigin?: string
      config?: { sourceOrigin?: string; lanOrigin?: string }
    }
    assert.equal(publicOverview.config?.sourceOrigin, publicOrigin)
    assert.equal(publicOverview.config?.lanOrigin, lanOrigin)
    assert.equal(publicOverview.lanOrigin, lanOrigin)
    assert.equal(publicOverview.sourceUrl, `${publicOrigin}/${token}`)

    const savedLan = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ lanOrigin: 'http://192.168.1.200:9530/' }),
    })
    assert.equal(savedLan.status, 200)
    const savedBody = await savedLan.json() as { code?: number; config?: { lanOrigin?: string } }
    assert.equal(savedBody.code, 0)
    assert.equal(savedBody.config?.lanOrigin, 'http://192.168.1.200:9530')

    const badLan = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ lanOrigin: 'ftp://192.168.1.200' }),
    })
    assert.equal(badLan.status, 400)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('proxy script keeps the browser entry port when the server origin has none', async () => {
  const { buildProxyScript } = await import('../src/gateway/proxy-script.js')
  const script = buildProxyScript('https://gateway.example.com', {
    resolveUrl: 'https://gateway.example.com/token/api/resolve',
  })
  let capturedUrl = ''
  let handler: ((request: unknown) => Promise<string>) | null = null
  const lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    on(name: string, fn: (request: unknown) => Promise<string>) { if (name === 'request') handler = fn },
    send() {},
    request(url: string, _options: unknown, callback: (error: Error | null, response: { statusCode: number; body: string }) => void) {
      capturedUrl = url
      callback(null, { statusCode: 200, body: JSON.stringify({ code: 0, url: 'https://example.invalid/ok.mp3' }) })
    },
  }
  const document = { currentScript: { src: 'https://gateway.example.com:8888/token' } }
  const location = { origin: 'https://gateway.example.com:8888' }
  const sandbox = { globalThis: { lx, document, location }, lx, document, location, URL }
  sandbox.globalThis = sandbox
  vm.runInNewContext(script, sandbox)
  assert.ok(handler)
  await (handler as (request: unknown) => Promise<string>)({ source: 'kw', action: 'musicUrl', info: {} })
  assert.equal(capturedUrl, 'https://gateway.example.com:8888/token/api/resolve')
})
