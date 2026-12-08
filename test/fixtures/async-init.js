const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, () => 'https://example.com/async.mp3')
setTimeout(() => {
  send(EVENT_NAMES.inited, {
    sources: {
      kw: { name: 'Async Fixture', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] },
    },
  })
}, 80)
