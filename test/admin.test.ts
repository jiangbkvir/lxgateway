import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer, waitFor, login } from './helpers.js'

const password = '{{SECRET_lxgateway-test-password}}'

test('admin login uses HttpOnly cookie and enforces CSRF', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-admin-'))
  const port = 39700 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)

    const anonymous = await fetch(`${baseUrl}/api/admin/session`)
    assert.equal(anonymous.status, 401)
    assert.equal((await fetch(`${baseUrl}/api/admin/sources`)).status, 401)

    const session = await login(baseUrl, password)
    assert.equal(session.response.status, 200)
    const setCookie = session.response.headers.getSetCookie()
    assert.ok(setCookie.some(value => value.includes('lxgateway_session=') && /HttpOnly/i.test(value)))
    assert.ok(session.csrf)

    const current = await fetch(`${baseUrl}/api/admin/session`, {
      headers: { Cookie: session.cookie },
    })
    assert.equal(current.status, 200)
    const currentBody = await current.json()
    assert.equal(currentBody.code, 0)
    assert.equal(currentBody.csrf, session.csrf)

    const forbidden = await fetch(`${baseUrl}/api/admin/records/prune`, {
      method: 'POST',
      headers: { Cookie: session.cookie },
    })
    assert.equal(forbidden.status, 403)

    const allowed = await fetch(`${baseUrl}/api/admin/records/prune`, {
      method: 'POST',
      headers: {
        Cookie: session.cookie,
        'X-CSRF-Token': session.csrf,
      },
    })
    assert.equal(allowed.status, 200)

    const logout = await fetch(`${baseUrl}/api/admin/logout`, {
      method: 'POST',
      headers: {
        Cookie: session.cookie,
        'X-CSRF-Token': session.csrf,
      },
    })
    assert.equal(logout.status, 200)
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/session`, {
        headers: { Cookie: session.cookie },
      })).status,
      401,
    )
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('admin static app is served below /admin with flat routing', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-admin-ui-'))
  const port = 40000 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)

    const redirect = await fetch(`${baseUrl}/admin`, { redirect: 'manual' })
    assert.equal(redirect.status, 301)
    assert.equal(redirect.headers.get('location'), '/admin/')

    const home = await fetch(`${baseUrl}/admin/`)
    assert.equal(home.status, 200)
    const html = await home.text()
    assert.match(html, /\/admin\/assets\//)
    assert.doesNotMatch(html, /\/web\/admin-ui\//)
    assert.match(html, /baseURL:"\/admin\/"/)

    const nested = await fetch(`${baseUrl}/admin/sources`)
    assert.equal(nested.status, 200)
    assert.match(await nested.text(), /id="__nuxt"/)

    const asset = html.match(/src="([^"]+\.js)"/)?.[1] ?? ''
    assert.ok(asset)
    const assetResponse = await fetch(`${baseUrl}${asset}`)
    assert.equal(assetResponse.status, 200)
    assert.match(assetResponse.headers.get('content-type') ?? '', /javascript/)

    const legacy = await fetch(`${baseUrl}/web/admin-ui/assets/${asset.split('/').pop()}`, {
      redirect: 'manual',
    })
    assert.equal(legacy.status, 301)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
