import type { IncomingMessage } from 'node:http'

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()

/** 只使用直连地址，不信任可伪造的 X-Forwarded-For。 */
export function clientAddress(req: IncomingMessage): string {
  return String(req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '')
}

export function rateLimit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfter: number } {
  const now = Date.now()
  if (buckets.size > 5000) {
    for (const [itemKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(itemKey)
    }
  }
  const current = buckets.get(key)
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { allowed: true, retryAfter: 0 }
  }
  current.count += 1
  if (current.count <= limit) return { allowed: true, retryAfter: 0 }
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) }
}

