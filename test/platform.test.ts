import test from 'node:test'
import assert from 'node:assert/strict'
import { PLATFORM_OPTIONS, platformLabel } from '../admin/composables/usePlatform.js'

test('every platform is displayed with its readable name only', () => {
  assert.ok(PLATFORM_OPTIONS.length > 0)
  for (const item of PLATFORM_OPTIONS) {
    const label = platformLabel(item.value)
    assert.ok(label.length > 0)
    assert.notEqual(label, item.value)
    assert.equal(label.includes(item.value), false)
  }
})
