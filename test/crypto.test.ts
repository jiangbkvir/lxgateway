import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { callScript } from '../src/lx/runtime.js'

const script = `
const { EVENT_NAMES, on, send, utils } = globalThis.lx
on(EVENT_NAMES.request, ({ info }) => {
  const output = utils.crypto.aesEncrypt(info.data, info.mode, info.key, info.iv)
  return utils.buffer.bufToString(output, 'hex')
})
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Crypto Fixture', actions: ['musicUrl'], qualitys: ['128k'] },
  },
})
`

const encrypt = (data: string, algorithm: string, key: string, iv: string | null): string => {
  const cipher = crypto.createCipheriv(algorithm, Buffer.from(key), iv == null ? null : Buffer.from(iv))
  return Buffer.concat([cipher.update(Buffer.from(data)), cipher.final()]).toString('hex')
}

const run = async (data: string, mode: string, key: string, iv: string): Promise<string> => {
  const result = await callScript({
    code: script,
    meta: { name: 'Crypto Fixture', file: 'crypto.js' },
    source: 'kw',
    action: 'musicUrl',
    info: { data, mode, key, iv },
  })
  return String(result.result)
}

test('aesEncrypt follows LX mode, key length and ECB/CBC semantics', async () => {
  const data = 'lxgateway-aes-check'
  const key128 = '0123456789abcdef'
  const key256 = '0123456789abcdef0123456789abcdef'
  const iv = 'abcdef9876543210'

  assert.equal(await run(data, 'aes-128-ecb', key128, ''), encrypt(data, 'aes-128-ecb', key128, null))
  assert.equal(await run(data, 'ecb', key128, ''), encrypt(data, 'aes-128-ecb', key128, null))
  assert.equal(await run(data, 'aes-128-cbc', key128, iv), encrypt(data, 'aes-128-cbc', key128, iv))
  assert.equal(await run(data, 'aes-256-cbc', key256, iv), encrypt(data, 'aes-256-cbc', key256, iv))
  assert.equal(await run(data, 'cbc', key256, iv), encrypt(data, 'aes-256-cbc', key256, iv))
})

