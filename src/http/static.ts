import fs from 'node:fs/promises'
import path from 'node:path'
import type { ServerResponse } from 'node:http'

export function staticContentType(pathname: string): string {
  const extension = path.extname(pathname).toLowerCase()
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  }[extension] ?? 'application/octet-stream'
}

export async function serveStatic(res: ServerResponse, file: string, contentType: string): Promise<void> {
  try {
    const body = await fs.readFile(file)
    const extension = path.extname(file).toLowerCase()
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    res.end(body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
  }
}
