import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { root } from './helpers.js'

const run = promisify(execFile)

interface ScenarioResult {
  sourceToken: string
  sources: number
  records: number
  updates: number
  files: { state: boolean; records: boolean; updates: boolean }
}

async function scenario(name: string): Promise<ScenarioResult> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), `lxgateway-store-${name}-`))
  const { stdout } = await run(process.execPath, [
    '--import', 'tsx',
    path.join(root, 'test/store-scenario.ts'),
    dataDir,
    name,
  ], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir },
  })
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as ScenarioResult
}

test('sqlite store migrates legacy files once and removes them', async () => {
  const result = await scenario('migrate')
  assert.equal(result.sourceToken, '{{SECRET_store-token}}')
  assert.equal(result.sources, 1)
  assert.equal(result.records, 1)
  assert.equal(result.updates, 1)
  assert.equal(result.files.state, false)
  assert.equal(result.files.records, false)
  assert.equal(result.files.updates, false)
})

test('sqlite store does not remove ndjson when state.json is absent', async () => {
  const result = await scenario('records-only')
  assert.equal(result.records, 1)
  assert.equal(result.files.records, true)
})
