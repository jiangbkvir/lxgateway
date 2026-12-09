const { EVENT_NAMES, on, send, request } = globalThis.lx
on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (source !== 'kw' || action !== 'musicUrl') return Promise.reject(new Error('unexpected request'))
  const upstream = String(globalThis.__PLAYABLE_BASE_URL__ ?? 'https://example.com')
    .replace(/\/$/, '') + `/${encodeURIComponent(info.musicInfo.songmid)}.mp3`
  return new Promise((resolve, reject) => {
    request(upstream, { method: 'GET' }, (error) => {
      if (error) return reject(error)
      resolve(upstream)
    })
  })
})
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Fixture Success', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  },
})
