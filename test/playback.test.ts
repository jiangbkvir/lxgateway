import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { verifyPlaybackUrl, clearPlaybackVerificationCache } from '../src/gateway/playback.js'
import { clearAudioFingerprints } from '../src/gateway/audio-fingerprint.js'

const audioBody = Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0021TIT2\u0000\u0000\u0000\u0005test', 'binary')
const promptBody = Buffer.concat([
  Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000', 'binary'),
  Buffer.alloc(8192, 0x2a),
])

async function startFixtureServer() {
  const requests: Array<{ pathname: string; method: string | undefined; range: string }> = []
  let cacheMode = 'ok'
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    requests.push({ pathname, method: req.method, range: req.headers.range ?? '' })

    if (pathname === '/ok.mp3') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
      return res.end(audioBody)
    }
    if (pathname === '/prompt.mp3') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': promptBody.length })
      return res.end(promptBody)
    }
    if (pathname === '/cache.mp3') {
      if (cacheMode === 'bad') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return res.end('<html>expired</html>')
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
      return res.end(audioBody)
    }
    if (pathname === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end('<html><body>blocked</body></html>')
    }
    if (pathname === '/head-ok-get-html') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end('<html><body>expired</body></html>')
    }
    if (pathname === '/octet-html') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      return res.end('<html><body>mislabeled</body></html>')
    }
    if (pathname === '/octet-audio') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      return res.end(audioBody)
    }
    if (pathname === '/no-type-audio') {
      res.writeHead(200)
      return res.end(audioBody)
    }
    if (pathname === '/no-type-garbage') {
      res.writeHead(200)
      return res.end(Buffer.from('this is not an audio stream'))
    }
    if (pathname === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end('{"code":200}')
    }
    if (pathname === '/expired') {
      res.writeHead(403, { 'Content-Type': 'text/plain' })
      return res.end('forbidden')
    }
    if (pathname === '/empty') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '0' })
      return res.end()
    }
    if (pathname === '/list.m3u8') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('#EXTM3U\n#EXT-X-VERSION:3\n')
    }
    if (pathname === '/no-range') {
      if (req.method === 'HEAD') {
        res.writeHead(405)
        return res.end()
      }
      if (req.headers.range) {
        res.writeHead(416, { 'Content-Range': `bytes */${audioBody.length}` })
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audioBody.length })
      return res.end(audioBody)
    }
    if (pathname === '/slow') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
        res.end(audioBody)
      }, 5000)
      req.on('close', () => clearTimeout(timer))
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    baseUrl,
    requests,
    setCacheMode(value: string) { cacheMode = value },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

test('playback verification accepts audio and rejects non-playable responses', async () => {
  clearPlaybackVerificationCache()
  const fixture = await startFixtureServer()
  try {
    const ok = await verifyPlaybackUrl(`${fixture.baseUrl}/ok.mp3`, { timeoutMs: 2000 })
    assert.equal(ok.contentType, 'audio/mpeg')
    assert.ok(fixture.requests.find(item => item.pathname === '/ok.mp3' && item.method === 'GET'))

    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/html`, { timeoutMs: 2000 }), /网页而非音频/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/head-ok-get-html`, { timeoutMs: 2000 }), /网页而非音频/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/octet-html`, { timeoutMs: 2000 }), /网页而非音频/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/json`, { timeoutMs: 2000 }), /网页而非音频/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/expired`, { timeoutMs: 2000 }), /HTTP 403/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/empty`, { timeoutMs: 2000 }), /响应内容为空/)
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/slow`, { timeoutMs: 500 }), /探测超时/)

    const playlist = await verifyPlaybackUrl(`${fixture.baseUrl}/list.m3u8`, { timeoutMs: 2000 })
    assert.equal(playlist.contentType, 'text/plain')

    assert.equal((await verifyPlaybackUrl(`${fixture.baseUrl}/octet-audio`, { timeoutMs: 2000 })).contentType, 'application/octet-stream')
    assert.equal((await verifyPlaybackUrl(`${fixture.baseUrl}/no-type-audio`, { timeoutMs: 2000 })).contentType, '')
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/no-type-garbage`, { timeoutMs: 2000 }), /不是有效音频/)
  } finally {
    await fixture.close()
  }
})

test('playback verification retries without Range and caches successful probes', async () => {
  clearPlaybackVerificationCache()
  const fixture = await startFixtureServer()
  try {
    const result = await verifyPlaybackUrl(`${fixture.baseUrl}/no-range`, { timeoutMs: 2000 })
    assert.equal(result.status, 200)
    assert.equal(fixture.requests.filter(item => item.pathname === '/no-range' && item.method === 'GET').length, 2)

    await verifyPlaybackUrl(`${fixture.baseUrl}/cache.mp3`, { timeoutMs: 2000 })
    fixture.setCacheMode('bad')
    const cached = await verifyPlaybackUrl(`${fixture.baseUrl}/cache.mp3`, { timeoutMs: 2000 })
    assert.equal(cached.cached, true)

    clearPlaybackVerificationCache()
    await assert.rejects(verifyPlaybackUrl(`${fixture.baseUrl}/cache.mp3`, { timeoutMs: 2000 }), /网页而非音频/)
  } finally {
    await fixture.close()
  }
})

test('playback verification blocks audio that the same platform returns for three different songs', async () => {
  clearPlaybackVerificationCache()
  clearAudioFingerprints()
  const fixture = await startFixtureServer()
  try {
    const url = `${fixture.baseUrl}/prompt.mp3`
    for (const songKey of ['song-a', 'song-b']) {
      const result = await verifyPlaybackUrl(url, {
        timeoutMs: 2000,
        fingerprint: { platform: 'kw', songKey, song: songKey },
      })
      assert.ok(result.fingerprint)
      assert.equal(result.totalBytes, promptBody.length)
    }
    await assert.rejects(
      verifyPlaybackUrl(url, {
        timeoutMs: 2000,
        fingerprint: { platform: 'kw', songKey: 'song-c', song: 'song-c' },
      }),
      /固定提示音/,
    )
    // 命中缓存后也必须在解析新歌曲时重新判定，不能把已拉黑的音频继续返回。
    await assert.rejects(
      verifyPlaybackUrl(url, {
        timeoutMs: 2000,
        fresh: true,
        fingerprint: { platform: 'kw', songKey: 'song-d', song: 'song-d' },
      }),
      /固定提示音/,
    )

    const ok = await verifyPlaybackUrl(`${fixture.baseUrl}/ok.mp3`, {
      timeoutMs: 2000,
      fingerprint: { platform: 'kw', songKey: 'short-song', song: 'short-song' },
    })
    assert.equal(ok.fingerprint, undefined)
  } finally {
    clearAudioFingerprints()
    await fixture.close()
  }
})
