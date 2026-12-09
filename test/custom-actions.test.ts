import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { root, startServer, waitFor, login } from './helpers.js'

const password = 'custom-actions-test-password'

test('custom upload keeps declared actions and replaces the previous file', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-custom-actions-'))
  const port = 41300 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({ dataDir, port, env: { ADMIN_PASSWORD: password } })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, password)
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }
    const code = await fs.readFile(path.join(root, 'test/fixtures/custom-actions.js'), 'utf8')

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/admin/source/custom`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: `${code}\n// upload ${attempt}`, fileName: 'custom-actions.js' }),
      })
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      assert.equal(body.code, 0)
      assert.deepEqual(body.source.platforms.kw.actions, ['musicUrl', 'lyric'])
      assert.deepEqual(body.source.platforms.kw.qualitys, ['128k', 'flac'])
    }

    assert.equal((await fs.readdir(path.join(dataDir, 'custom'))).length, 1)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
