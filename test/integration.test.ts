import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { root, startServer, waitFor, readDatabase, login } from './helpers.js'
import { persistentScriptName } from '../src/lx/script-name.js'
import { startPlayableServer } from './fixtures/playable-server.js'

const password = '{{SECRET_lxgateway-test-password}}'

async function writeFixtureSources(dataDir: string, playableBaseUrl: string) {
  const scripts = path.join(dataDir, 'scripts', 'test')
  await fs.mkdir(scripts, { recursive: true })
  await fs.writeFile(
    path.join(scripts, 'f.js'),
    await fs.readFile(path.join(root, 'test/fixtures/failing.js')),
  )
  const successCode = await fs.readFile(path.join(root, 'test/fixtures/success.js'), 'utf8')
  await fs.writeFile(path.join(scripts, 's.js'), successCode.replace('https://example.com', playableBaseUrl))
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 2,
      admin: null,
      runtime: { syncOnStart: false, cacheTtlSeconds: 0, verifyPlayback: false, mediaProxy: false },
      release: { tag: 'test' },
      sources: [
        {
          key: 'f.js',
          fileName: 'f.js',
          category: '一般',
          name: 'Failing',
          enabled: true,
          platforms: { kw: { name: 'Failing', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
        {
          key: 's.js',
          fileName: 's.js',
          category: '优质',
          name: 'Success',
          enabled: true,
          platforms: { kw: { name: 'Success', actions: ['musicUrl'], qualitys: ['128k'] } },
        },
      ],
      health: {},
      sessions: {},
    }),
  )
}

test('resolver auto-orders candidates, fails over, and keeps token route random', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-resolve-'))
  const playable = await startPlayableServer()
  await writeFixtureSources(dataDir, playable.baseUrl)
  const port = 39120 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: {
      ADMIN_PASSWORD: password,
    },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)

    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(token)
    assert.equal(await fs.stat(path.join(dataDir, 'state.json')).then(() => true).catch(() => false), false)

    const resolveUrl = `${baseUrl}/${token}/api/resolve`
    const response = await fetch(resolveUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'LX Music Desktop/0.0.1' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid: 'xyz' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0)
    assert.equal(body.url, `${playable.baseUrl}/xyz.mp3`)
    assert.ok(body.attempts.some((item: { result?: string }) => item.result === 'success'))

    const session = await login(baseUrl, password)
    const recordsResponse = await fetch(`${baseUrl}/api/admin/records`, {
      headers: { Cookie: session.cookie },
    })
    assert.equal(recordsResponse.status, 200)
    const recordsBody = await recordsResponse.json()
    assert.equal(recordsBody.code, 0)
    assert.equal(recordsBody.stats.total, 1)
    assert.equal(recordsBody.stats.uniqueIps, recordsBody.stats.total)
    assert.equal(recordsBody.stats.uniqueUsers, 1)
    assert.equal(recordsBody.stats.clientTypes[0].name, 'lx-music')
    assert.equal(recordsBody.stats.clientTypes[0].ips, 1)
    assert.equal(recordsBody.stats.clientTypes[0].users, 1)
    assert.equal(recordsBody.stats.sourceKeys[0].name, '优质/s.js/Success')
    assert.equal(recordsBody.stats.sourceKeys[0].success, 1)
    assert.equal(recordsBody.records[0].clientIp, '127.0.0.1')
    assert.equal(recordsBody.records[0].clientType, 'lx-music')

    assert.equal((await fetch(`${baseUrl}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })).status, 404)
    assert.equal((await fetch(`${baseUrl}/source.js`)).status, 404)

    const repeated = await fetch(resolveUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid: 'xyz' } },
      }),
    })
    const repeatedBody = await repeated.json()
    assert.equal(repeatedBody.code, 0)
    assert.equal(repeatedBody.sourceKey, '优质/s.js/Success')
    assert.equal(repeatedBody.attempts[0].result, 'success')

    const sourceResponse = await fetch(`${baseUrl}/${token}`)
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /globalThis/)
    assert.match(sourceScript, new RegExp(`${baseUrl.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}/${token}/api/resolve`))
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playable.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('resolver keeps working from musicScript after release snapshots are removed', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-persist-'))
  const playable = await startPlayableServer()
  const scripts = path.join(dataDir, 'scripts', 'test')
  const musicDir = path.join(dataDir, 'musicScript')
  await fs.mkdir(scripts, { recursive: true })
  await fs.mkdir(musicDir, { recursive: true })
  const successCode = await fs.readFile(path.join(root, 'test/fixtures/success.js'), 'utf8')
    .then(value => value.replace('https://example.com', playable.baseUrl))
  await fs.writeFile(path.join(scripts, 's.js'), successCode)

  const source = {
    key: 's.js',
    fileName: 's.js',
    category: '优质',
    name: 'Success',
    enabled: true,
    platforms: { kw: { name: 'Success', actions: ['musicUrl'], qualitys: ['128k'] } },
  }
  await fs.writeFile(
    path.join(musicDir, persistentScriptName(source)),
    successCode,
  )
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 2,
      admin: null,
      runtime: { syncOnStart: false, cacheTtlSeconds: 0, verifyPlayback: false, mediaProxy: false },
      release: { tag: 'test' },
      sources: [source],
      health: {},
      sessions: {},
    }),
  )

  const port = 39580 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password, MUSIC_SCRIPT_DIR: musicDir },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const database = readDatabase(dataDir)
    const token = database.setting('sourceToken')
    database.close()
    assert.ok(token)
    // 模拟版本快照被清理，只保留独立挂载的 musicScript 目录。
    await fs.rm(scripts, { recursive: true, force: true })

    const response = await fetch(`${baseUrl}/${token}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'kw',
        action: 'musicUrl',
        info: { type: '128k', musicInfo: { songmid: 'persisted' } },
      }),
    })
    const body = await response.json()
    assert.equal(body.code, 0)
    assert.equal(body.url, `${playable.baseUrl}/persisted.mp3`)
    assert.equal(body.sourceKey, '优质/s.js/Success')
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playable.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
