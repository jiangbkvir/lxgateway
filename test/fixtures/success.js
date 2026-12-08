const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (source !== 'kw' || action !== 'musicUrl') return Promise.reject(new Error('unexpected request'))
  return Promise.resolve(`https://example.com/${encodeURIComponent(info.musicInfo.songmid)}.mp3`)
})
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Fixture Success', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  },
})
