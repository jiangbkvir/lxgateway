import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { invalidateScriptCache, loadCachedScript } from '../src/gateway/script-cache.js'

test('script file cache is invalidated after a source file is replaced', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lxgateway-cache-'))
  const file = path.join(dir, 'source.js')
  try {
    await fs.writeFile(file, 'globalThis.version = 1')
    assert.equal(await loadCachedScript(file), 'globalThis.version = 1')

    await fs.writeFile(file, 'globalThis.version = 2')
    assert.equal(await loadCachedScript(file), 'globalThis.version = 1')

    invalidateScriptCache()
    assert.equal(await loadCachedScript(file), 'globalThis.version = 2')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
