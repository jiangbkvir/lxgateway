import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveLyric, resolvePic } from '../src/gateway/metadata.js'

type MockHandler = (url: string) => unknown

async function withFetch(handler: MockHandler, run: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const result = handler(url)
    const body = typeof result === 'string' ? result : JSON.stringify(result)
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    await run()
  } finally {
    globalThis.fetch = original
  }
}

test('cover resolution normalizes client image urls', async () => {
  const tx = await resolvePic({
    source: 'tx',
    info: { musicInfo: { songmid: 'pic-tx-1', img: 'https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg' } },
  })
  assert.equal(tx.url, 'https://y.gtimg.cn/music/photo_new/T002R500x500M000abc.jpg')

  const mg = await resolvePic({
    source: 'mg',
    info: { musicInfo: { songmid: 'pic-mg-1', img: '/data/oss/resource/00/5x/41/cover.webp' } },
  })
  assert.equal(mg.url, 'https://d.musicapp.migu.cn/data/oss/resource/00/5x/41/cover.webp')
})

test('lyric resolution parses platform response', async () => {
  await withFetch(url => {
    assert.match(url, /music\.163\.com\/api\/song\/lyric/)
    return { lrc: { lyric: '[00:01.00]hello' }, tlyric: { lyric: '[00:01.00]你好' } }
  }, async () => {
    const result = await resolveLyric({ source: 'wy', info: { musicInfo: { songmid: 'lyric-wy-1' } } })
    assert.equal(result.code, 0)
    assert.equal(result.provider, 'netease')
    assert.equal(result.lyric, '[00:01.00]hello')
    assert.equal(result.tlyric, '[00:01.00]你好')
  })
})

test('lyric resolution falls back to qq search when platform has no lyric', async () => {
  await withFetch(url => {
    if (url.includes('m.kuwo.cn')) return { data: null, status: 301 }
    if (url.includes('client_search_cp')) {
      return { data: { song: { list: [{ songmid: 'fallback-mid', songname: '测试歌曲', singer: [{ name: '测试歌手' }], albummid: 'album-1' }] } } }
    }
    if (url.includes('fcg_query_lyric_new')) return { lyric: '[00:02.00]fallback lyric', trans: '' }
    throw new Error(`unexpected url: ${url}`)
  }, async () => {
    const result = await resolveLyric({
      source: 'kw',
      info: { musicInfo: { songmid: 'lyric-kw-fallback', name: '测试歌曲', singer: '测试歌手' } },
    })
    assert.equal(result.provider, 'qqmusic')
    assert.equal(result.lyric, '[00:02.00]fallback lyric')
  })
})

test('cover resolution falls back to qq search album cover', async () => {
  await withFetch(url => {
    assert.match(url, /client_search_cp/)
    return { data: { song: { list: [{ songmid: 'cover-mid', songname: '封面歌曲', singer: [{ name: '封面歌手' }], albummid: 'cover-album' }] } } }
  }, async () => {
    const result = await resolvePic({
      source: 'kg',
      info: { musicInfo: { songmid: 'pic-kg-fallback', name: '封面歌曲', singer: '封面歌手' } },
    })
    assert.equal(result.url, 'https://y.gtimg.cn/music/photo_new/T002R500x500M000cover-album.jpg')
  })
})
