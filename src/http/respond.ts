import type { IncomingMessage, ServerResponse } from 'node:http'
import { platformOrder } from '../config/index.js'
import type { Platform } from '../types.js'

export type JsonBody = Record<string, unknown>

export const asRecord = (value: unknown): JsonBody =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonBody : {}

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const isPlatform = (value: unknown): value is Platform =>
  typeof value === 'string' && (platformOrder as readonly string[]).includes(value)

export const json = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
): void => {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(payload)
}

export async function readBody(req: IncomingMessage, limit = 2 * 1024 * 1024): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function readJson(req: IncomingMessage, limit = 2 * 1024 * 1024): Promise<JsonBody> {
  const text = await readBody(req, limit)
  return text ? asRecord(JSON.parse(text)) : {}
}
