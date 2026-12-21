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
    assert.match(html, /\/admin\/app\.js/)
    assert.match(html, /\/admin\/styles\.css/)
    assert.doesNotMatch(html, /\/web\/admin-ui\//)

    const nested = await fetch(`${baseUrl}/admin/sources`)
    assert.equal(nested.status, 200)
    const nestedHtml = await nested.text()
    assert.match(nestedHtml, /id="app"/)
    assert.match(nestedHtml, /\/admin\/app\.js/)

    const about = await fetch(`${baseUrl}/admin/about`)
    assert.equal(about.status, 200)
    const aboutHtml = await about.text()
    assert.match(aboutHtml, /id="app"/)
    assert.match(aboutHtml, /\/admin\/app\.js/)

    const assetResponse = await fetch(`${baseUrl}/admin/app.js`)
    assert.equal(assetResponse.status, 200)
    assert.match(assetResponse.headers.get('content-type') ?? '', /javascript/)
    const appJs = await assetResponse.text()
    assert.match(appJs, /下载音源 JS/)
    assert.match(appJs, /音源脚本加密（混淆）/)
    assert.match(appJs, /obfuscateSource/)
    assert.match(appJs, /alwaysHighestQuality/)
    assert.match(appJs, /始终返回最高可用音质/)
    assert.match(appJs, /actualQuality/)
    assert.match(appJs, /execCommand\('copy'\)/)
    assert.match(appJs, /复制失败，请手动复制地址/)
    assert.match(appJs, /关于/)
    assert.match(appJs, /hub\.docker\.com/)
    assert.match(appJs, /header-icon-link/)
    assert.match(appJs, /renderReleaseNotes/)
    assert.match(appJs, /更新日志/)
    assert.match(appJs, /自动更新执行日志/)
    assert.match(appJs, /查看 GitHub Release/)
    assert.match(appJs, /服务请求/)
    assert.match(appJs, /独立 IP/)
    assert.match(appJs, /客户端用户/)
    assert.match(appJs, /使用来源/)

    const cssResponse = await fetch(`${baseUrl}/admin/styles.css`)
    assert.equal(cssResponse.status, 200)
    assert.match(cssResponse.headers.get('content-type') ?? '', /css/)
    const css = await cssResponse.text()
    assert.match(css, /\.header-icon-link/)
    assert.match(css, /\.about-meta-grid/)
    assert.match(css, /\.release-notes-panel/)

    const legacy = await fetch(`${baseUrl}/web/admin-ui/app.js`, {
      redirect: 'manual',
    })
    assert.equal(legacy.status, 301)
    assert.equal(legacy.headers.get('location'), '/admin/app.js')
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})

test('self update status restores persisted release notes', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-self-update-'))
  await fs.writeFile(path.join(dataDir, 'self-update.json'), JSON.stringify({
    lastCheck: '2026-12-14T09:25:00.000Z',
    lastSuccess: null,
    lastError: null,
    inProgress: null,
    history: [],
    latest: {
      version: '1.0.5',
      tag: 'v1.0.5',
      name: 'v1.0.5',
      url: 'https://github.com/example/repo/releases/tag/v1.0.5',
      body: '### Features\n\n- 支持展示更新日志',
      publishedAt: '2026-12-14T09:24:44Z',
      checkedAt: '2026-12-14T09:25:00.000Z',
    },
  }))
  const port = 40300 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password, APP_VERSION: '1.0.4' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, password)
    const response = await fetch(`${baseUrl}/api/admin/system/update`, {
      headers: { Cookie: session.cookie },
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.code, 0)
    assert.equal(body.currentVersion, '1.0.4')
    assert.equal(body.latest.version, '1.0.5')
    assert.equal(body.latest.body, '### Features\n\n- 支持展示更新日志')
    assert.equal(body.latest.updateAvailable, true)
    assert.equal(body.latest.url, 'https://github.com/example/repo/releases/tag/v1.0.5')
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
