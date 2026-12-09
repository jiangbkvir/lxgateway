import test from 'node:test'
import assert from 'node:assert/strict'
import { persistentScriptName } from '../src/lx/script-name.js'

test('persistent script names are stable and filesystem safe', () => {
  assert.equal(
    persistentScriptName({ category: '优质', fileName: 'a.js', name: '示例音源' }),
    '优质__a__示例音源.js',
  )
})

test('persistent script names strip path separators and directory traversal', () => {
  const name = persistentScriptName({ category: '../etc', fileName: '../../x.js', name: 'a/b' })
  assert.equal(name.includes('/'), false)
  assert.equal(name.includes('\\'), false)
  assert.equal(name.endsWith('.js'), true)
})

test('persistent script names stay within filesystem byte limits', () => {
  const longName = '很长的音源名称'.repeat(30)
  const first = persistentScriptName({ category: '优质', fileName: 'a.js', name: longName })
  const second = persistentScriptName({ category: '优质', fileName: 'a.js', name: `${longName}2` })
  assert.ok(Buffer.byteLength(first) <= 200, `${Buffer.byteLength(first)} bytes`)
  assert.notEqual(first, second)
  assert.equal(first.endsWith('.js'), true)
})
