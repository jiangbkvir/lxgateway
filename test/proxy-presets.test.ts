import test from 'node:test'
import assert from 'node:assert/strict'
import { DOWNLOAD_PROXY_PRESETS, runtimeDefaults, upgradeDownloadProxyTemplate } from '../src/config/index.js'

const legacyTemplate = [
  'https://gh-proxy.com/{url}',
  'https://ghproxy.net/{url}',
  'https://github.moeyy.xyz/{url}',
  'https://ghfast.top/{url}',
].join('\n')

test('default download proxy template contains common GitHub proxies', () => {
  assert.ok(DOWNLOAD_PROXY_PRESETS.length >= 8)
  for (const template of DOWNLOAD_PROXY_PRESETS) {
    assert.match(template, /\{url\}/)
  }
  assert.equal(runtimeDefaults.downloadProxyTemplate, DOWNLOAD_PROXY_PRESETS.join('\n'))
})

test('legacy proxy template upgrades once while custom templates stay untouched', () => {
  assert.equal(upgradeDownloadProxyTemplate(legacyTemplate), DOWNLOAD_PROXY_PRESETS.join('\n'))
  assert.equal(
    upgradeDownloadProxyTemplate(legacyTemplate.replace(/\n/g, '\r\n')),
    DOWNLOAD_PROXY_PRESETS.join('\n'),
  )
  assert.equal(upgradeDownloadProxyTemplate('https://example.com/{url}'), 'https://example.com/{url}')
  assert.equal(upgradeDownloadProxyTemplate(''), '')
})
