import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { root, startServer, waitFor, login } from './helpers.js'
import { startPlayableServer } from './fixtures/playable-server.js'

const password = '{{SECRET_lxgateway-test-password}}'

test('custom source upload, inspect, and delete', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-custom-'))
  const port = 40500 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const playable = await startPlayableServer()
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password, TEST_PLAYABLE_BASE_URL: playable.baseUrl },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, password)
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }
    const runtime = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ verifyPlayback: false }),
    })
    assert.equal(runtime.status, 200)
    const code = await fs.readFile(path.join(root, 'test/fixtures/success.js'), 'utf8')
      .then(value => value.replace('https://example.com', playable.baseUrl))

    const upload = await fetch(`${baseUrl}/api/admin/source/custom`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, fileName: 'custom-success.js' }),
    })
    const uploaded = await upload.json()
    assert.equal(upload.status, 200, JSON.stringify(uploaded))
    assert.equal(uploaded.code, 0)
    assert.equal(uploaded.source.custom, true)
    assert.equal(uploaded.source.category, '自定义')
    assert.ok(uploaded.source.platforms.kw)

    const customFiles = await fs.readdir(path.join(dataDir, 'custom'))
    assert.equal(customFiles.length, 1)

    const list = await fetch(`${baseUrl}/api/admin/sources`, {
      headers: { Cookie: session.cookie },
    })
    const listBody = await list.json()
    assert.equal(listBody.code, 0)
    assert.equal(listBody.sources.filter((item: { custom?: boolean }) => item.custom).length, 1)
    assert.equal(listBody.order, undefined)

    const testResult = await fetch(`${baseUrl}/api/admin/source/test`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        key: uploaded.source.key,
        platform: 'kw',
        quality: '128k',
        info: { musicInfo: { songmid: 'custom' } },
      }),
    })
    const testBody = await testResult.json()
    assert.equal(testBody.code, 0)
    assert.match(testBody.url, new RegExp(`^${playable.baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/]+\\.mp3$`))

    const removed = await fetch(`${baseUrl}/api/admin/source/custom`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ key: uploaded.source.key }),
    })
    assert.equal(removed.status, 200)
    assert.equal((await fs.readdir(path.join(dataDir, 'custom'))).length, 0)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    await playable.close()
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('rotating source route invalidates the old address', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-rotate-'))
  const port = 41000 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, password)
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }

    const before = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Cookie: session.cookie },
    })
    const beforeBody = await before.json()
    const oldRoute = beforeBody.sourceRoute
    assert.ok(oldRoute)
    assert.equal((await fetch(`${baseUrl}${oldRoute}`)).status, 200)

    const rotated = await fetch(`${baseUrl}/api/admin/source-route`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ legacySourceRoute: false }),
    })
    const rotatedBody = await rotated.json()
    assert.equal(rotatedBody.code, 0)
    assert.notEqual(rotatedBody.route, oldRoute)

    assert.equal((await fetch(`${baseUrl}${oldRoute}`)).status, 404)
    assert.equal((await fetch(`${baseUrl}${oldRoute}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })).status, 404)
    assert.equal((await fetch(`${baseUrl}${rotatedBody.route}`)).status, 200)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
