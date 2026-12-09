const { EVENT_NAMES, on, send } = globalThis.lx

on(EVENT_NAMES.request, ({ action }) => {
  if (action !== 'musicUrl') throw new Error('unsupported action')
  return 'https://example.com/custom-actions.mp3'
})

send(EVENT_NAMES.inited, {
  sources: {
    kw: {
      name: 'Actions Fixture',
      type: 'music',
      actions: ['musicUrl', 'lyric'],
      qualitys: ['128k', 'flac'],
    },
  },
})
