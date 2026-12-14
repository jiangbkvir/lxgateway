import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSemver, compareVersion, isNewerVersion, isDevBuild, semverTag, currentAppVersion } from '../src/self-update/version.js'
import { encodePlan, decodePlan } from '../src/self-update/plan.js'
import type { UpdatePlan } from '../src/self-update/plan.js'
import { decodeChunkedBody } from '../src/self-update/docker.js'
import { dedupeBinds, parseBind } from '../src/self-update/binds.js'
import { normalizeCachedRelease } from '../src/self-update/store.js'

test('parseSemver handles leading v, prerelease and rejects invalid input', () => {
  assert.deepEqual(parseSemver('v1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [] })
  assert.deepEqual(parseSemver('2.0.0-beta.1'), { major: 2, minor: 0, patch: 0, prerelease: ['beta', '1'] })
  assert.equal(parseSemver('1.2'), null)
  assert.equal(parseSemver(''), null)
  assert.equal(parseSemver(null), null)
})

test('compareVersion follows semver ordering', () => {
  assert.ok(compareVersion('1.2.4', '1.2.3') > 0)
  assert.ok(compareVersion('1.2.3', '1.2.3') === 0)
  assert.ok(compareVersion('1.2.3-beta.1', '1.2.3') < 0)
  assert.ok(compareVersion('1.2.3-beta.10', '1.2.3-beta.2') > 0)
  assert.ok(compareVersion('2.0.0', '1.9.9') > 0)
})

test('isNewerVersion ignores dev versions', () => {
  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true)
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false)
  assert.equal(isNewerVersion('1.0.0', '0.0.0-dev-abc123'), true)
})

test('isDevBuild detects untagged builds', () => {
  assert.equal(isDevBuild('0.0.0-dev'), true)
  assert.equal(isDevBuild('0.0.0-dev-abc123'), true)
  assert.equal(isDevBuild('1.0.0-dev'), true)
  assert.equal(isDevBuild('1.0.0'), false)
  assert.equal(isDevBuild('1.0.0-rc.1'), false)
})

test('semverTag strips build metadata and prefix', () => {
  assert.equal(semverTag('v3.1.4'), '3.1.4')
  assert.equal(semverTag('1.0.0-rc.1+build.5'), '1.0.0-rc.1')
  assert.equal(semverTag('not-a-version'), null)
})

test('currentAppVersion prefers APP_VERSION', () => {
  const previous = process.env.APP_VERSION
  try {
    process.env.APP_VERSION = '9.9.9'
    assert.equal(currentAppVersion(), '9.9.9')
    delete process.env.APP_VERSION
    assert.ok(currentAppVersion().length > 0)
  } finally {
    if (previous === undefined) delete process.env.APP_VERSION
    else process.env.APP_VERSION = previous
  }
})

test('update plan survives base64 round trip', () => {
  const plan: UpdatePlan = {
    mode: 'update',
    target: 'lxgateway',
    oldContainerId: 'abc123',
    oldName: 'lxgateway',
    currentContainerId: 'abc123',
    image: 'jiangbkvir/lxgateway:1.2.3',
    fromVersion: '1.2.2',
    toVersion: '1.2.3',
    createdAt: '2026-01-01T00:00:00.000Z',
    container: {
      env: ['HOST=0.0.0.0'],
      binds: ['./data:/app/data'],
      restartPolicy: { Name: 'unless-stopped' },
      networkMode: 'bridge',
      portBindings: { '3000/tcp': [{ HostPort: '9530' }] },
    },
  }
  assert.deepEqual(decodePlan(encodePlan(plan)), plan)
})

test('decodeChunkedBody handles Docker chunked responses', () => {
  assert.equal(decodeChunkedBody(Buffer.from('c\r\n{"Id":"abc"}\r\n0\r\n\r\n')).toString(), '{"Id":"abc"}')
  assert.equal(decodeChunkedBody(Buffer.from('4\r\n{"a"\r\n3\r\n:1}\r\n0\r\n\r\n')).toString(), '{"a":1}')
  assert.equal(decodeChunkedBody(Buffer.from('5;ext=1\r\nhello\r\n0\r\n\r\n')).toString(), 'hello')
})

test('parseBind accepts bind, volume, mode and Windows forms', () => {
  assert.deepEqual(parseBind('/opt/data:/app/data:rw'), {
    source: '/opt/data',
    destination: '/app/data',
    mode: 'rw',
  })
  assert.deepEqual(parseBind('music-scripts:/app/data/musicScript'), {
    source: 'music-scripts',
    destination: '/app/data/musicScript',
    mode: '',
  })
  assert.deepEqual(parseBind('/opt/data:/app/data:ro'), {
    source: '/opt/data',
    destination: '/app/data',
    mode: 'ro',
  })
  assert.deepEqual(parseBind('C:\\data:/app/data'), {
    source: 'C:\\data',
    destination: '/app/data',
    mode: '',
  })
  assert.deepEqual(parseBind('/app/anonymous'), {
    source: '',
    destination: '/app/anonymous',
    mode: '',
  })
  assert.equal(parseBind(''), null)
})

test('dedupeBinds keeps one mount per destination', () => {
  const binds = dedupeBinds([
    '/var/run/docker.sock:/var/run/docker.sock:rw',
    '/opt/lxgateway/data:/app/data:rw',
    '/opt/lxgateway/musicScript:/app/data/musicScript:rw',
    '/var/run/docker.sock:/var/run/docker.sock',
    '/opt/lxgateway/data:/app/data',
    '/opt/lxgateway/musicScript:/app/data/musicScript',
  ])
  assert.deepEqual(binds, [
    '/var/run/docker.sock:/var/run/docker.sock:rw',
    '/opt/lxgateway/data:/app/data:rw',
    '/opt/lxgateway/musicScript:/app/data/musicScript:rw',
  ])
})

test('dedupeBinds prefers absolute source and preserves mount order', () => {
  assert.deepEqual(
    dedupeBinds(['./data:/app/data', '/opt/lxgateway/data:/app/data']),
    ['/opt/lxgateway/data:/app/data'],
  )
  assert.deepEqual(
    dedupeBinds(['data:/app/data', 'data:/app/other', '/app/data']),
    ['data:/app/data', 'data:/app/other'],
  )
})

test('normalizeCachedRelease keeps release notes and rejects unsafe data', () => {
  const cached = normalizeCachedRelease({
    version: '1.0.5',
    tag: 'v1.0.5',
    name: 'v1.0.5',
    url: 'https://github.com/example/repo/releases/tag/v1.0.5',
    body: '### Features\n\n- support release notes',
    publishedAt: '2026-12-14T09:24:44Z',
    checkedAt: '2026-12-14T09:25:00.000Z',
  })
  assert.deepEqual(cached, {
    version: '1.0.5',
    tag: 'v1.0.5',
    name: 'v1.0.5',
    url: 'https://github.com/example/repo/releases/tag/v1.0.5',
    body: '### Features\n\n- support release notes',
    publishedAt: '2026-12-14T09:24:44Z',
    checkedAt: '2026-12-14T09:25:00.000Z',
  })
  assert.equal(normalizeCachedRelease({ body: 'missing version' }), null)
  assert.equal(normalizeCachedRelease({
    version: '1.0.5',
    checkedAt: '2026-12-14T09:25:00.000Z',
    url: 'javascript:alert(1)',
  })?.url, null)
})
