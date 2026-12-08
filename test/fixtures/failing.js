const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, () => Promise.reject(new Error('fixture failure')))
send(EVENT_NAMES.inited, {
  sources: {
    kw: { name: 'Fixture Failing', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k', 'flac', 'flac24bit'] },
  },
})
