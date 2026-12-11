import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MIN_FINGERPRINT_BYTES,
  audioPayloadOffset,
  checkAudioFingerprint,
  clearAudioFingerprints,
  fingerprintAudioPayload,
} from '../src/gateway/audio-fingerprint.js'

function id3Tag(padding: number): Buffer {
  const header = Buffer.alloc(10)
  header.write('ID3', 0, 'latin1')
  header[3] = 4
  header[4] = 0
  header[5] = 0
  header[6] = (padding >> 21) & 0x7f
  header[7] = (padding >> 14) & 0x7f
  header[8] = (padding >> 7) & 0x7f
  header[9] = padding & 0x7f
  return Buffer.concat([header, Buffer.alloc(padding, 0x11)])
}

function audioPayload(size = 8192, seed = 0x2a): Buffer {
  const payload = Buffer.alloc(size, seed)
  payload[0] = 0xff
  payload[1] = 0xfb
  payload[2] = 0x90
  payload[3] = 0x64
  return payload
}

const context = {
  platform: 'kw',
  fingerprint: 'a'.repeat(64),
  totalBytes: 123456,
}

test('audio fingerprint skips ID3/FLAC tags and hashes only the payload', () => {
  const payload = audioPayload()
  const plain = fingerprintAudioPayload(payload)
  assert.ok(plain)

  const smallTag = Buffer.concat([id3Tag(64), payload])
  const largeTag = Buffer.concat([id3Tag(4096), payload])
  assert.equal(audioPayloadOffset(smallTag), 10 + 64)
  assert.equal(audioPayloadOffset(largeTag), 10 + 4096)
  assert.equal(fingerprintAudioPayload(smallTag.subarray(audioPayloadOffset(smallTag))), plain)
  assert.equal(fingerprintAudioPayload(largeTag.subarray(audioPayloadOffset(largeTag))), plain)

  const flacHeader = (last: boolean, length: number): Buffer => {
    const header = Buffer.alloc(4)
    header.writeUInt32BE(((last ? 0x80000000 : 0) | length) >>> 0)
    return header
  }
  const flac = Buffer.concat([
    Buffer.from('fLaC', 'latin1'),
    flacHeader(false, 4),
    Buffer.alloc(4, 0x22),
    flacHeader(true, 0),
    payload,
  ])
  assert.equal(audioPayloadOffset(flac), 16)
  assert.equal(fingerprintAudioPayload(flac.subarray(audioPayloadOffset(flac))), plain)

  const different = fingerprintAudioPayload(audioPayload(8192, 0x2b))
  assert.ok(different)
  assert.notEqual(different, plain)
})

test('audio fingerprint ignores payloads that are too small to identify', () => {
  assert.equal(fingerprintAudioPayload(Buffer.alloc(MIN_FINGERPRINT_BYTES - 1, 0x2a)), null)
  assert.ok(fingerprintAudioPayload(Buffer.alloc(MIN_FINGERPRINT_BYTES, 0x2a)))
})

test('the same prompt audio is blocked after three different songs return it', () => {
  clearAudioFingerprints()
  try {
    assert.equal(checkAudioFingerprint({ ...context, songKey: 'song-a' }).blocked, false)
    assert.equal(checkAudioFingerprint({ ...context, songKey: 'song-b' }).blocked, false)
    const third = checkAudioFingerprint({ ...context, songKey: 'song-c' })
    assert.equal(third.blocked, true)
    assert.equal(third.justBlocked, true)
    assert.equal(third.songCount, 3)
    assert.equal(checkAudioFingerprint({ ...context, songKey: 'song-d' }).blocked, true)
  } finally {
    clearAudioFingerprints()
  }
})

test('repeated checks for the same song do not inflate the prompt count', () => {
  clearAudioFingerprints()
  try {
    for (let index = 0; index < 6; index += 1) {
      const decision = checkAudioFingerprint({ ...context, songKey: 'same-song' })
      assert.equal(decision.blocked, false)
      assert.equal(decision.songCount, 1)
    }
  } finally {
    clearAudioFingerprints()
  }
})

test('different total sizes are not accumulated as the same prompt audio', () => {
  clearAudioFingerprints()
  try {
    assert.equal(checkAudioFingerprint({ ...context, totalBytes: 100, songKey: 'song-a' }).blocked, false)
    const mismatch = checkAudioFingerprint({ ...context, totalBytes: 200, songKey: 'song-b' })
    assert.equal(mismatch.blocked, false)
    assert.equal(mismatch.songCount, 1)
    assert.equal(checkAudioFingerprint({ ...context, totalBytes: 100, songKey: 'song-c' }).blocked, false)
    assert.equal(checkAudioFingerprint({ ...context, totalBytes: 100, songKey: 'song-d' }).blocked, true)
  } finally {
    clearAudioFingerprints()
  }
})
