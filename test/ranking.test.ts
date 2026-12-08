import test from 'node:test'
import assert from 'node:assert/strict'
import { rankSources, sourceKeyOf } from '../src/gateway/ranking.js'
import type { HealthInfo, SourceEntry } from '../src/types.js'

const source = (fileName: string, qualitys: string[] = ['128k', '320k'], enabled = true): SourceEntry => ({
  category: '优质',
  fileName,
  name: fileName.replace(/\.js$/, ''),
  enabled,
  platforms: {
    kw: { name: fileName, actions: ['musicUrl'], qualitys },
  },
})

const stateWith = (sources: SourceEntry[], health: Record<string, Record<string, HealthInfo>> = {}) => ({
  sources,
  health,
})

const healthOf = (overrides: Partial<HealthInfo> = {}): HealthInfo => ({
  failures: 0,
  until: null,
  lastSuccess: new Date().toISOString(),
  successCount: 10,
  failCount: 0,
  avgMs: 180,
  score: 40,
  ...overrides,
})

test('successful, fast and recent sources rank before failed or slow sources', () => {
  const fast = source('fast.js')
  const slow = source('slow.js')
  const state = stateWith([slow, fast], {
    [sourceKeyOf(fast)]: {
      kw: healthOf({ successCount: 20, avgMs: 120, score: 60 }),
    },
    [sourceKeyOf(slow)]: {
      kw: healthOf({
        failures: 2,
        successCount: 2,
        failCount: 8,
        avgMs: 4200,
        score: -20,
        lastSuccess: new Date(Date.now() - 7 * 86400000).toISOString(),
      }),
    },
  })

  const ranked = rankSources(state, 'kw', '128k', { healthScoreHalfLifeHours: 72 })
  assert.equal(ranked[0].key, sourceKeyOf(fast))
  assert.equal(ranked[0].rank, 1)
  assert.ok(ranked[0].score > ranked[1].score)
})

test('positive stored health score boosts a source instead of penalizing it', () => {
  const boosted = source('boosted.js')
  const neutral = source('neutral.js')
  const base = {
    failures: 0,
    lastSuccess: new Date().toISOString(),
    successCount: 5,
    failCount: 0,
    avgMs: 500,
  }
  const state = stateWith([neutral, boosted], {
    [sourceKeyOf(neutral)]: { kw: healthOf({ ...base, score: 0 }) },
    [sourceKeyOf(boosted)]: { kw: healthOf({ ...base, score: 80 }) },
  })

  const ranked = rankSources(state, 'kw', '128k', { healthScoreHalfLifeHours: 72 })
  assert.equal(ranked[0].key, sourceKeyOf(boosted))
})

test('cooldown and disabled sources are excluded, while lower quality sources remain fallback candidates', () => {
  const ready = source('ready.js', ['flac', 'flac24bit'])
  const cooling = source('cooling.js', ['flac', 'flac24bit'])
  const disabled = source('disabled.js', ['128k'], false)
  const unsupported = source('unsupported.js', ['128k'])
  const state = stateWith([cooling, ready, disabled, unsupported], {
    [sourceKeyOf(cooling)]: {
      kw: healthOf({ failures: 3, until: new Date(Date.now() + 300000).toISOString(), score: -24 }),
    },
    [sourceKeyOf(ready)]: {
      kw: healthOf({ successCount: 3, avgMs: 300 }),
    },
  })

  const ranked = rankSources(state, 'kw', 'flac24bit', { healthScoreHalfLifeHours: 72 })
  const readyItem = ranked.find(item => item.key === sourceKeyOf(ready))
  assert.ok(readyItem)
  assert.equal(readyItem.rank, 1)
  assert.equal(readyItem.qualityMatch, 3)
  assert.equal(ranked.find(item => item.key === sourceKeyOf(cooling))?.rank, null)
  assert.equal(ranked.find(item => item.key === sourceKeyOf(cooling))?.skipReason, 'cooldown')
  assert.equal(ranked.find(item => item.key === sourceKeyOf(disabled))?.skipReason, 'disabled')
  const fallback = ranked.find(item => item.key === sourceKeyOf(unsupported))
  assert.ok(fallback)
  assert.equal(fallback.qualityMatch, 1)
  assert.equal(fallback.effectiveQuality, '128k')
  assert.ok((fallback.rank ?? 0) > (readyItem.rank ?? 0))

  const eligibleOnly = rankSources(state, 'kw', 'flac24bit', {}, { includeUnavailable: false })
  assert.deepEqual(eligibleOnly.map(item => item.key), [sourceKeyOf(ready), sourceKeyOf(unsupported)])
})

test('ranking is deterministic when scores are otherwise equal', () => {
  const first = source('a.js')
  const second = source('b.js')
  const state = stateWith([second, first], {
    [sourceKeyOf(first)]: { kw: healthOf({ successCount: 0, failCount: 0, avgMs: 0, score: 0, lastSuccess: null }) },
    [sourceKeyOf(second)]: { kw: healthOf({ successCount: 0, failCount: 0, avgMs: 0, score: 0, lastSuccess: null }) },
  })

  const one = rankSources(state, 'kw', '128k', {}).map(item => item.key)
  const two = rankSources(state, 'kw', '128k', {}).map(item => item.key)
  assert.deepEqual(one, two)
})
