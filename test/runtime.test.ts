import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer, waitFor, login } from './helpers.js'
import { DOWNLOAD_PROXY_PRESETS } from '../src/config/index.js'

const password = '{{SECRET_lxgateway-test-password}}'

test('runtime configuration is persisted in database and returned through admin API', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-runtime-'))
  const port = 41200 + Math.floor(Math.random() * 300)
  const baseUrl = `http://127.0.0.1:${port}`
  const child = startServer({
    dataDir,
    port,
    env: { ADMIN_PASSWORD: password, SYNC_ON_START: 'false' },
  })

  try {
    await waitFor(`${baseUrl}/healthz`)
    const session = await login(baseUrl, password)
    const headers = {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    }

    const initialResponse = await fetch(`${baseUrl}/api/admin/runtime`, { headers })
    assert.equal(initialResponse.status, 200)
    const initialBody = await initialResponse.json()
    assert.equal(initialBody.code, 0)
    assert.deepEqual(initialBody.downloadProxyPresets, DOWNLOAD_PROXY_PRESETS)
    assert.deepEqual(initialBody.config, {
      syncIntervalHours: 6,
      syncOnStart: false,
      sourceName: 'LX 音源聚合网关',
      sourceOrigin: '',
      lanOrigin: '',
      obfuscateSource: false,
      githubApiUrl: 'https://api.github.com/repos/guoyue2010/lxmusic-',
      githubToken: '',
      downloadProxyTemplate: DOWNLOAD_PROXY_PRESETS.join('\n'),
      cacheTtlSeconds: 120,
      verifyPlayback: true,
      verifyTimeoutMs: 5000,
      mediaProxy: true,
      alwaysHighestQuality: true,
      cooldownSeconds: 300,
      failureThreshold: 3,
      resolveBudgetMs: 22000,
      requestTimeoutMs: 15000,
      maxParallelCandidates: 2,
      hedgeDelayMs: 350,
      healthScoreHalfLifeHours: 72,
      maxRecordAgeDays: 30,
      maxRecordRows: 50000,
    })
    const updatedResponse = await fetch(`${baseUrl}/api/admin/runtime`, {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        syncIntervalHours: 8,
        syncOnStart: false,
        sourceName: '测试网关',
        sourceOrigin: 'https://configured.example.com:8888',
        obfuscateSource: true,
        githubToken: 'github_pat_test_token',
        cacheTtlSeconds: 30,
        verifyPlayback: false,
        verifyTimeoutMs: 2500,
        mediaProxy: false,
        alwaysHighestQuality: false,
        cooldownSeconds: 60,
        failureThreshold: 2,
        resolveBudgetMs: 12000,
        requestTimeoutMs: 2000,
        maxParallelCandidates: 1,
        hedgeDelayMs: 0,
        healthScoreHalfLifeHours: 24,
        githubApiUrl: 'https://example.com/custom',
      }),
    })
    assert.equal(updatedResponse.status, 200)
    const updatedBody = await updatedResponse.json()
    assert.equal(updatedBody.code, 0)
    assert.equal(updatedBody.config.syncIntervalHours, 8)
    assert.equal(updatedBody.config.syncOnStart, false)
    assert.equal(updatedBody.config.sourceName, '测试网关')
    assert.equal(updatedBody.config.sourceOrigin, 'https://configured.example.com:8888')
    assert.equal(updatedBody.config.obfuscateSource, true)
    assert.equal(updatedBody.config.githubApiUrl, 'https://api.github.com/repos/guoyue2010/lxmusic-', 'GitHub 地址不应被修改')
    assert.equal(updatedBody.config.githubToken, '********', 'GitHub Token 不应明文回显')
    assert.equal(updatedBody.config.verifyPlayback, false)
    assert.equal(updatedBody.config.verifyTimeoutMs, 2500)
    assert.equal(updatedBody.config.mediaProxy, false)
    assert.equal(updatedBody.config.alwaysHighestQuality, false)
    assert.equal(updatedBody.config.resolveBudgetMs, 12000)
    assert.equal(updatedBody.config.maxParallelCandidates, 1)
    assert.equal(updatedBody.config.hedgeDelayMs, 0)
    assert.equal(updatedBody.config.healthScoreHalfLifeHours, 24)

    const checkResponse = await fetch(`${baseUrl}/api/admin/runtime`, { headers })
    assert.equal(checkResponse.status, 200)
    const checkedBody = await checkResponse.json()
    assert.equal(checkedBody.config.syncIntervalHours, 8)
    assert.equal(checkedBody.config.githubToken, '********')
    assert.equal(checkedBody.config.alwaysHighestQuality, false)
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    assert.equal(child.testLogs.stderr.includes('启动失败'), false, child.testLogs.stderr)
  }
})
