import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readDatabase, startServer, waitFor, login } from './helpers.js'

test('gateway script and admin overview use the external origin with port', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lx-origin-'))
  const port = 40400 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: 'test-password' },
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
    }
    const sourceResponse = await fetch(`${baseUrl}/${token}`, {
      headers: {
        Referer: `${externalOrigin}/`,
        ...proxyHeaders,
      },
    })
    assert.equal(sourceResponse.status, 200)
    const sourceScript = await sourceResponse.text()
    assert.match(sourceScript, /@homepage https:\/\/gateway\.example\.com:8888/)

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
    }
    assert.equal(overview.sourceUrl, `${externalOrigin}/${token}`)
    assert.equal(overview.resolveUrl, `${externalOrigin}/${token}/api/resolve`)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
