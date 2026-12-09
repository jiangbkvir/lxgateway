import http from 'node:http'
import type { AddressInfo } from 'node:net'

const audio = Buffer.concat([
  Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0021TIT2\u0000\u0000\u0000\u0005test', 'binary'),
  Buffer.alloc(2048, 0x41),
])

export async function startPlayableServer() {
  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range) {
      const start = range[1] ? Number(range[1]) : 0
      const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1
      const chunk = audio.subarray(start, end + 1)
      res.writeHead(206, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': chunk.length,
        'Content-Range': `bytes ${start}-${end}/${audio.length}`,
        'Accept-Ranges': 'bytes',
      })
      return res.end(chunk)
    }
    if (requestUrl.pathname === '/favicon.ico') {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length })
    res.end(audio)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}
