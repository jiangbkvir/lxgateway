import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer, waitFor, readDatabase, login } from './helpers.js'
import type { TestServer } from './helpers.js'
import { startPlayableServer } from './fixtures/playable-server.js'

const password = '{{SECRET_lxgateway-test-password}}'

function qualityFixture(baseUrl: string, delayMs: number): string {
  return `
const { EVENT_NAMES, on, send, request } = globalThis.lx
on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (source !== 'kw' || action !== 'musicUrl') return Promise.reject(new Error('unexpected request'))
  const songmid = String(info.musicInfo.songmid)
  const quality = String(info.type || '')
  const upstream = ${JSON.stringify(baseUrl)} + '/' + encodeURIComponent(songmid) + '-' + encodeURIComponent(quality) + '.mp3'
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      request(upstream, { method: 'GET' }, (error) => {
        if (error) return reject(error)
        resolve(upstream)
      })
    }, ${delayMs})
  })
})
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Quality Fixture', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  },
})
`
}

async function waitForStdout(child: TestServer, pattern: RegExp): Promise<void> {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (pattern.test(child.testLogs.stdout)) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.match(child.testLogs.stdout, pattern)
}

test('alwaysHighestQuality defaults on, reports requested and actual quality, and can be disabled', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-quality-'))
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  const playable = await startPlayableServer()
  await fs.writeFile(path.join(scripts, 's.js'), qualityFixture(playable.baseUrl, 200))
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 2,
      admin: null,
      runtime: {
        syncOnStart: false,
        cacheTtlSeconds: 30,
        verifyPlayback: true,
        verifyTimeoutMs: 2000,
        mediaProxy: false,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
      },
      release: { tag: 'test' },
      sources: [
        {
          key: 's.js',
          fileName: 's.js',
          category: '优质',
          name: 'Quality Fixture',
          enabled: true,
          platforms: {
            kw: {
              name: 'Quality Fixture',
              actions: ['musicUrl'],
              qualitys: ['128k', '320k', 'flac', 'flac24bit'],
            },
          },
        },
      ],
      health: {},
      sessions: {},
    }),
  )

  const port = 45000 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({ dataDir, port, env: { ADMIN_PASSWORD: password } })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(token)

    const resolveRoute = `${baseUrl}/${token}/api/resolve`
    const resolve = async (songmid: string, type: string, source = 'kw') => {
      const response = await fetch(resolveRoute, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          action: 'musicUrl',
          info: { type, musicInfo: { songmid } },
        }),
      })
      return { response, body: await response.json() }
    }

    const highest = await resolve('cache-song', '128k')
    assert.equal(highest.response.status, 200, JSON.stringify(highest.body))
    assert.equal(highest.body.code, 0)
    assert.equal(highest.body.requestedQuality, '128k')
    assert.equal(highest.body.actualQuality, 'flac24bit')
    assert.equal(highest.body.quality, 'flac24bit')
    assert.equal(highest.body.cached, false)
    assert.match(highest.body.url, /cache-song-flac24bit\.mp3$/)

    await waitForStdout(child, /\[resolve\] kw action=[^\n]*requestedQuality=128k/)
    await waitForStdout(child, /\[resolve\] kw [^\n]*requestedQuality=128k actualQuality=flac24bit/)
    const accessLog = await fs.readFile(path.join(dataDir, 'access.log'), 'utf8')
    assert.match(accessLog, /RESULT [^\n]*source=kw[^\n]*requestedQuality=128k actualQuality=flac24bit/)

    const session = await login(baseUrl, password)
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }
    const runtimeBody = await (await fetch(`${baseUrl}/api/admin/runtime`, { headers })).json()
    assert.equal(runtimeBody.config.alwaysHighestQuality, true)
    const overviewBody = await (await fetch(`${baseUrl}/api/admin/overview`, { headers })).json()
    assert.equal(overviewBody.config.alwaysHighestQuality, true)
    const rankingBody = await (await fetch(`${baseUrl}/api/admin/sources?platform=kw&quality=128k`, { headers })).json()
    assert.equal(rankingBody.ranking.items[0].effectiveQuality, 'flac24bit')
    assert.equal(rankingBody.ranking.items[0].qualityMatch, 3)

    const cached = await resolve('cache-song', '320k')
    assert.equal(cached.response.status, 200, JSON.stringify(cached.body))
    assert.equal(cached.body.code, 0)
    assert.equal(cached.body.cached, true)
    assert.equal(cached.body.requestedQuality, '320k')
    assert.equal(cached.body.actualQuality, 'flac24bit')
    assert.equal(cached.body.quality, 'flac24bit')
    assert.equal(cached.body.url, highest.body.url)

    const firstPromise = resolve('parallel-song', '128k')
    await new Promise(resolveDelay => setTimeout(resolveDelay, 50))
    const secondPromise = resolve('parallel-song', '320k')
    const [first, second] = await Promise.all([firstPromise, secondPromise])
    assert.equal(first.body.code, 0, JSON.stringify(first.body))
    assert.equal(second.body.code, 0, JSON.stringify(second.body))
    assert.equal(first.body.requestedQuality, '128k')
    assert.equal(second.body.requestedQuality, '320k')
    assert.equal(first.body.actualQuality, 'flac24bit')
    assert.equal(second.body.actualQuality, 'flac24bit')
    const coalesced = [first, second].filter(item => item.body.coalesced === true)
    assert.equal(coalesced.length, 1)
    assert.equal(coalesced[0].body.cached, true)

    const sourceTestResponse = await fetch(`${baseUrl}/api/admin/source/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        key: '优质/s.js/Quality Fixture',
        platform: 'kw',
        quality: '128k',
        info: { songmid: 'source-test' },
      }),
    })
    const sourceTestBody = await sourceTestResponse.json()
    assert.equal(sourceTestBody.code, 0, JSON.stringify(sourceTestBody))
    assert.equal(sourceTestBody.requestedQuality, '128k')
    assert.equal(sourceTestBody.actualQuality, '128k')
    assert.match(sourceTestBody.url, /source-test-128k\.mp3$/)

    const recordsBody = await (await fetch(`${baseUrl}/api/admin/records?platform=kw`, { headers })).json()
    const cacheRecords = recordsBody.records.filter((record: { song?: string }) => record.song === 'cache-song')
    assert.equal(cacheRecords.length, 2)
    assert.deepEqual(cacheRecords.map((record: { quality?: string }) => record.quality).sort(), ['128k', '320k'])
    assert.ok(cacheRecords.every((record: { actualQuality?: string }) => record.actualQuality === 'flac24bit'))

    const updateResponse = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ alwaysHighestQuality: false, cacheTtlSeconds: 0 }),
    })
    const updateBody = await updateResponse.json()
    assert.equal(updateBody.code, 0)
    assert.equal(updateBody.config.alwaysHighestQuality, false)
    const overviewAfter = await (await fetch(`${baseUrl}/api/admin/overview`, { headers })).json()
    assert.equal(overviewAfter.config.alwaysHighestQuality, false)

    const requested = await resolve('requested-song', '320k')
    assert.equal(requested.response.status, 200, JSON.stringify(requested.body))
    assert.equal(requested.body.requestedQuality, '320k')
    assert.equal(requested.body.actualQuality, '320k')
    assert.equal(requested.body.quality, '320k')
    assert.match(requested.body.url, /requested-song-320k\.mp3$/)

    const requestedLow = await resolve('requested-song-low', '128k')
    assert.equal(requestedLow.response.status, 200, JSON.stringify(requestedLow.body))
    assert.equal(requestedLow.body.requestedQuality, '128k')
    assert.equal(requestedLow.body.actualQuality, '128k')
    assert.match(requestedLow.body.url, /requested-song-low-128k\.mp3$/)

    const failed = await resolve('missing-song', '128k', 'tx')
    assert.equal(failed.response.status, 502)
    assert.equal(failed.body.code, 1)
    assert.equal(failed.body.requestedQuality, '128k')
    assert.equal(failed.body.actualQuality, null)
    const finalAccessLog = await fs.readFile(path.join(dataDir, 'access.log'), 'utf8')
    assert.match(finalAccessLog, /source=tx[^\n]*code=1[^\n]*requestedQuality=128k actualQuality=-/)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playable.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
