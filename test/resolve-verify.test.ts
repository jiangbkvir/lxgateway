import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { startServer, waitFor, readDatabase } from './helpers.js'

const password = '{{SECRET_lxgateway-test-password}}'
const audioBody = Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0021TIT2\u0000\u0000\u0000\u0005test', 'binary')
const promptBody = Buffer.concat([
  Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000', 'binary'),
  Buffer.alloc(8192, 0x2a),
])

function sourceScript(url: string) {
  return `
const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, () => ${JSON.stringify(url)})
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Local Fixture', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] },
  },
})
`
}

async function startPlaybackServer() {
  let token = 'v1'
  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname
    if (pathname === '/current') {
      const origin = `http://${req.headers.host}`
      const payload = JSON.stringify({ url: `${origin}/token.mp3?token=${token}` })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) })
      return res.end(payload)
    }
    if (pathname === '/token.mp3') {
      if (requestUrl.searchParams.get('token') !== token) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' })
        return res.end('<html>expired</html>')
      }
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
      if (range) {
        const start = range[1] ? Number(range[1]) : 0
        const end = range[2] ? Math.min(Number(range[2]), audioBody.length - 1) : audioBody.length - 1
        const chunk = audioBody.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': chunk.length,
          'Content-Range': `bytes ${start}-${end}/${audioBody.length}`,
          'Accept-Ranges': 'bytes',
        })
        return res.end(chunk)
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
      return res.end(audioBody)
    }
    if (pathname === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end('<html>blocked</html>')
    }
    if (pathname === '/fake.flac') {
      res.writeHead(200, { 'Content-Type': 'audio/flac' })
      return res.end('{"code":403,"msg":"expired"}')
    }
    if (pathname === '/real.flac') {
      const flac = Buffer.concat([Buffer.from('fLaC', 'binary'), Buffer.alloc(1024, 0x2a)])
      res.writeHead(200, { 'Content-Type': 'audio/flac', 'Content-Length': flac.length })
      return res.end(flac)
    }
    if (pathname === '/ok.mp3') {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
      if (range) {
        const start = range[1] ? Number(range[1]) : 0
        const end = range[2] ? Math.min(Number(range[2]), audioBody.length - 1) : audioBody.length - 1
        const chunk = audioBody.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': chunk.length,
          'Content-Range': `bytes ${start}-${end}/${audioBody.length}`,
          'Accept-Ranges': 'bytes',
        })
        return res.end(chunk)
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
      return res.end(audioBody)
    }
    if (pathname === '/prompt.mp3') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': promptBody.length })
      return res.end(promptBody)
    }
    if (pathname === '/play.m3u8') {
      const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:1,\nseg.ts\n'
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(playlist) })
      return res.end(playlist)
    }
    if (pathname === '/key.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 4 })
      return res.end(Buffer.from('key!'))
    }
    if (pathname === '/seg.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': 4 })
      return res.end(Buffer.from([0x47, 0x40, 0x11, 0x10]))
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
    kw: { name: 'Dynamic Fixture', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] },
  },
})
`
}

test('resolver skips a source whose URL is not playable and falls through to the next source', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-verify-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(path.join(scripts, 'a-bad.js'), sourceScript(`${playback.baseUrl}/html`))
  await fs.writeFile(path.join(scripts, 'b-good.js'), sourceScript(`${playback.baseUrl}/ok.mp3`))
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
        mediaProxy: false,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
      },
      release: { tag: 'test' },
      sources: [
        {
          key: 'a-bad.js',
          fileName: 'a-bad.js',
          category: '一般',
          name: 'A Bad',
          enabled: true,
          platforms: { kw: { name: 'A Bad', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
        {
          key: 'b-good.js',
          fileName: 'b-good.js',
          category: '优质',
          name: 'B Good',
          enabled: true,
          platforms: { kw: { name: 'B Good', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {},
      sessions: {},
    }),
  )

  const port = 41800 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({ dataDir, port, env: { ADMIN_PASSWORD: password } })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(token)

    const response = await fetch(`${baseUrl}/${token}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid: 'verify' } },
      }),
    })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(body.code, 0)
    assert.equal(body.url, `${playback.baseUrl}/ok.mp3`)
    assert.equal(body.sourceKey, '优质/b-good.js/B Good')
    const failed = body.attempts.find((attempt: { result: string }) => attempt.result === 'fail')
    assert.ok(failed, JSON.stringify(body.attempts))
    assert.match(String(failed.error ?? ''), /返回地址不可播放/)
    const succeeded = body.attempts.find((attempt: { result: string }) => attempt.result === 'success')
    assert.ok(succeeded, JSON.stringify(body.attempts))
    assert.equal(succeeded.verified, true)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('resolver rejects a fake audio/flac response and falls through to the next source', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-flac-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(path.join(scripts, 'a-fake.js'), sourceScript(`${playback.baseUrl}/fake.flac`))
  await fs.writeFile(path.join(scripts, 'b-real.js'), sourceScript(`${playback.baseUrl}/real.flac`))
  const fakeHealthKey = '优质/a-fake.js/A Fake'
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
        mediaProxy: false,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
      },
      release: { tag: 'test' },
      sources: [
        {
          key: 'a-fake.js',
          fileName: 'a-fake.js',
          category: '优质',
          name: 'A Fake',
          enabled: true,
          platforms: { kw: { name: 'A Fake', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
        {
          key: 'b-real.js',
          fileName: 'b-real.js',
          category: '一般',
          name: 'B Real',
          enabled: true,
          platforms: { kw: { name: 'B Real', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {
        [fakeHealthKey]: {
          kw: {
            successCount: 20,
            failCount: 0,
            failures: 0,
            avgMs: 10,
            lastSuccess: new Date().toISOString(),
            score: 80,
          },
        },
      },
      sessions: {},
    }),
  )

  const port = 43000 + Math.floor(Math.random() * 300)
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
        info: { type: '128k', musicInfo: { songmid: 'fake-flac' } },
      }),
    })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(body.code, 0, JSON.stringify(body))
    assert.equal(body.url, `${playback.baseUrl}/real.flac`)
    const failed = body.attempts.find((attempt: { result: string }) => attempt.result === 'fail')
    const succeeded = body.attempts.find((attempt: { result: string }) => attempt.result === 'success')
    assert.ok(failed, JSON.stringify(body.attempts))
    assert.match(String(failed.error ?? ''), /返回地址不可播放/)
    assert.ok(succeeded, JSON.stringify(body.attempts))
    assert.equal(succeeded.verified, true)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('media proxy streams the resolved audio and preserves Range requests', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-media-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(path.join(scripts, 'good.js'), sourceScript(`${playback.baseUrl}/ok.mp3`))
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
          key: 'good.js',
          fileName: 'good.js',
          category: '优质',
          name: 'Good',
          enabled: true,
          platforms: { kw: { name: 'Good', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {},
      sessions: {},
    }),
  )

  const port = 42100 + Math.floor(Math.random() * 300)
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
        info: { type: '128k', musicInfo: { songmid: 'media' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0, JSON.stringify(body))
    assert.equal(body.proxied, true)
    assert.match(body.url, new RegExp(`^${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${token}/media/`))

    const media = await fetch(body.url)
    assert.equal(media.status, 200)
    assert.equal(media.headers.get('content-type'), 'audio/mpeg')
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), audioBody)

    const ranged = await fetch(body.url, { headers: { Range: 'bytes=0-3' } })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.headers.get('content-range'), `bytes 0-3/${audioBody.length}`)
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), audioBody.subarray(0, 4))
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('media proxy refreshes an expired upstream URL once and keeps playback working', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-refresh-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(
    path.join(scripts, 'dynamic.js'),
    dynamicSourceScript(`${playback.baseUrl}/current`),
  )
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

  const port = 42700 + Math.floor(Math.random() * 300)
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
        info: { type: '128k', musicInfo: { songmid: 'refresh' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0, JSON.stringify(body))
    assert.equal(body.proxied, true)

    playback.rotate()
    const media = await fetch(body.url)
    assert.equal(media.status, 200)
    assert.equal(media.headers.get('content-type'), 'audio/mpeg')
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), audioBody)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('media proxy rewrites HLS playlists and proxies their segments', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-hls-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(path.join(scripts, 'playlist.js'), sourceScript(`${playback.baseUrl}/play.m3u8`))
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
          key: 'playlist.js',
          fileName: 'playlist.js',
          category: '优质',
          name: 'Playlist',
          enabled: true,
          platforms: { kw: { name: 'Playlist', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {},
      sessions: {},
    }),
  )

  const port = 42400 + Math.floor(Math.random() * 300)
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
        info: { type: '128k', musicInfo: { songmid: 'playlist' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0, JSON.stringify(body))
    assert.equal(body.playlist, true)
    assert.match(body.url, /\/media\/[^/]+\.m3u8$/)

    const playlistResponse = await fetch(body.url)
    assert.equal(playlistResponse.status, 200)
    assert.match(playlistResponse.headers.get('content-type') ?? '', /mpegurl/)
    const playlist = await playlistResponse.text()
    assert.match(playlist, /URI="[^"]+\/media\/[^"]+"/)
    const segmentUrl = playlist.split('\n').find(line => line && !line.startsWith('#'))
    assert.ok(segmentUrl)
    assert.match(segmentUrl, /\/media\/[^/]+\.ts$/)

    const segment = await fetch(segmentUrl)
    assert.equal(segment.status, 200)
    assert.equal(segment.headers.get('content-type'), 'video/mp2t')
    assert.deepEqual(Buffer.from(await segment.arrayBuffer()), Buffer.from([0x47, 0x40, 0x11, 0x10]))
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('resolver falls through to the next source after the platform prompt audio is learned', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-prompt-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playback = await startPlaybackServer()
  await fs.writeFile(path.join(scripts, 'a-prompt.js'), sourceScript(`${playback.baseUrl}/prompt.mp3`))
  await fs.writeFile(path.join(scripts, 'b-ok.js'), sourceScript(`${playback.baseUrl}/ok.mp3`))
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
        mediaProxy: false,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
      },
      release: { tag: 'test' },
      sources: [
        {
          key: 'a-prompt.js',
          fileName: 'a-prompt.js',
          category: '优质',
          name: 'A Prompt',
          enabled: true,
          platforms: { kw: { name: 'A Prompt', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
        {
          key: 'b-ok.js',
          fileName: 'b-ok.js',
          category: '一般',
          name: 'B Ok',
          enabled: true,
          platforms: { kw: { name: 'B Ok', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {
        '优质/a-prompt.js/A Prompt': {
          kw: {
            successCount: 20,
            failCount: 0,
            failures: 0,
            avgMs: 10,
            lastSuccess: new Date().toISOString(),
            score: 80,
          },
        },
      },
      sessions: {},
    }),
  )

  const port = 43300 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({ dataDir, port, env: { ADMIN_PASSWORD: password } })

  const resolve = async (songmid: string) => {
    const response = await fetch(`${baseUrl}/${token}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid } },
      }),
    })
    return response.json()
  }

  let token = ''
  try {
    await waitFor(`${baseUrl}/healthz`)
    const database = readDatabase(dataDir)
    token = String(database.setting('sourceToken') ?? '')
    database.close()
    assert.ok(token)

    for (const songmid of ['prompt-one', 'prompt-two']) {
      const body = await resolve(songmid)
      assert.equal(body.code, 0, JSON.stringify(body))
      assert.equal(body.url, `${playback.baseUrl}/prompt.mp3`, JSON.stringify(body))
    }

    const third = await resolve('prompt-three')
    assert.equal(third.code, 0, JSON.stringify(third))
    assert.equal(third.url, `${playback.baseUrl}/ok.mp3`)
    const failed = third.attempts.find((attempt: { result: string }) => attempt.result === 'fail')
    assert.ok(failed, JSON.stringify(third.attempts))
    assert.match(String(failed.error ?? ''), /返回地址不可播放/)
    assert.match(String(failed.error ?? ''), /固定提示音/)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playback.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
