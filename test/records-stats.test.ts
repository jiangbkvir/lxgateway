import test from 'node:test'
import assert from 'node:assert/strict'
import { recordStats, type RecordMetricsRow } from '../src/store/records.js'

function row(overrides: Partial<RecordMetricsRow>): RecordMetricsRow {
  return {
    time: '2026-12-21T10:00:00.000Z',
    success: true,
    sourceKey: '优质/s.js/Success',
    clientIp: '10.0.0.1',
    clientType: 'lx-music',
    clientLabel: 'LX Music',
    ...overrides,
  }
}

test('recordStats summarizes clients, sources, IPs and users without admin tests', () => {
  const stats = recordStats([
    row({}),
    row({ time: '2026-12-21T10:01:00.000Z', success: false, sourceKey: null }),
    row({
      time: '2026-12-21T10:02:00.000Z',
      sourceKey: '一般/t.js/Other',
      clientType: 'browser',
      clientLabel: '浏览器',
    }),
    row({ time: '2026-12-21T10:03:00.000Z', clientIp: '10.0.0.2' }),
    row({
      time: '2026-12-21T10:04:00.000Z',
      sourceKey: '后台/x.js/Test',
      clientIp: null,
      clientType: 'admin-test',
      clientLabel: '后台测试',
    }),
  ])

  assert.equal(stats.total, 4)
  assert.equal(stats.success, 3)
  assert.equal(stats.failed, 1)
  assert.equal(stats.sourceCount, 2)
  assert.equal(stats.uniqueIps, 2)
  assert.equal(stats.uniqueUsers, 3)
  assert.equal(stats.all.total, 5)
  assert.equal(stats.all.sourceCount, 3)
  assert.deepEqual(stats.clientTypes, [
    { name: 'lx-music', requests: 3, ips: 2, users: 2 },
    { name: 'browser', requests: 1, ips: 1, users: 1 },
  ])
  assert.deepEqual(stats.sourceKeys, [
    { name: '优质/s.js/Success', requests: 2, success: 2, ips: 2 },
    { name: '一般/t.js/Other', requests: 1, success: 1, ips: 1 },
  ])
  assert.equal(stats.users.length, 3)
  assert.equal(stats.users.some(user => user.type === 'admin-test'), false)
})
