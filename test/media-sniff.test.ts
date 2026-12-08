import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { startServer, waitFor, readDatabase } from './helpers.js'

const password = 'local-test-pass'
const audio = Buffer.concat([
  Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0021TIT2\u0000\u0000\u0000\u0005test', 'binary'),
  Buffer.alloc(2048, 0x41),
])

function sendAudio(req: IncomingMessage, res: ServerResponse) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  if (range) {
    const start = range[1] ? Number(range[1]) : 0
    const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1
    const chunk = audio.subarray(start, end + 1)
    res.writeHead(206, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': chunk.length,
      'Content-Range': `bytes ${start}-${end}/${audio.length}`,
      'Accept-Ranges': 'bytes',
    })
    return res.end(chunk)
  }
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length })
  res.end(audio)
}

async function startFixture() {
  let token = 'v1'
  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (requestUrl.pathname === '/current') {
      const origin = `http://${req.headers.host}`
      const payload = JSON.stringify({ url: `${origin}/flaky.mp3?token=${token}` })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) })
      return res.end(payload)
    }
    if (requestUrl.pathname === '/flaky.mp3') {
      if (requestUrl.searchParams.get('token') !== token) {
        // 模拟真实上游：短链过期后仍返回 200，并把网页错误地标成 audio/mpeg。
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
        return res.end('<html>expired</html>')
      }
      return sendAudio(req, res)
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    rotate: () => { token = `v${Date.now()}` },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

function dynamicSourceScript(currentUrl: string) {
  return `
const { EVENT_NAMES, request, on, send } = globalThis.lx
on(EVENT_NAMES.request, () => new Promise((resolve, reject) => {
  request(${JSON.stringify(currentUrl)}, { method: 'GET' }, (error, response) => {
    if (error) return reject(error)
    resolve(response.body.url)
  })
}))
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Sniff Fixture', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] },
  },
})
`
}

test('media proxy refreshes when an expired upstream labels an HTML page as audio', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-sniff-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const fixture = await startFixture()
  await fs.writeFile(path.join(scripts, 'dynamic.js'), dynamicSourceScript(`${fixture.baseUrl}/current`))
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 2,
      admin: null,
      runtime: {
        syncOnStart: false,
        cacheTtlSeconds: 0,
        verifyPlayback: true,
        verifyTimeoutMs: 2000,
        mediaProxy: true,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
      },
      release: { tag: 'test' },
      sources: [
        {
          key: 'dynamic.js',
          fileName: 'dynamic.js',
          category: '优质',
          name: 'Dynamic',
          enabled: true,
          platforms: { kw: { name: 'Dynamic', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {},
      sessions: {},
    }),
  )

  const port = 43700 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({ dataDir, port, env: { ADMIN_PASSWORD: password } })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()

    const response = await fetch(`${baseUrl}/${token}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid: 'sniff' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0, JSON.stringify(body))
    assert.equal(body.proxied, true)

    fixture.rotate()
    const media = await fetch(body.url)
    assert.equal(media.status, 200)
    assert.equal(media.headers.get('content-type'), 'audio/mpeg')
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), audio)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await fixture.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
