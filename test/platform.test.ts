import test from 'node:test'
import assert from 'node:assert/strict'
import { platformOrder, platformLabels } from '../src/config/index.js'

test('every platform is displayed with its readable name only', () => {
  assert.ok(platformOrder.length > 0)
  for (const value of platformOrder) {
    const label = platformLabels[value]
    assert.ok(label.length > 0)
    assert.notEqual(label, value)
    assert.equal(label.includes(value), false)
  }
})
