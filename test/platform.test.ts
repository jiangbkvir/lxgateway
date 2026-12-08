import test from 'node:test'
import assert from 'node:assert/strict'
import { PLATFORM_OPTIONS, platformLabel } from '../admin/composables/usePlatform.js'

test('every platform is displayed with a readable name and its short code', () => {
  assert.ok(PLATFORM_OPTIONS.length > 0)
  for (const item of PLATFORM_OPTIONS) {
    const label = platformLabel(item.value)
    assert.match(label, new RegExp(`\\S+ ${item.value}$`))
    assert.notEqual(label, item.value)
  }
})
