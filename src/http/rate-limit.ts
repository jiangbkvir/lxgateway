import type { IncomingMessage } from 'node:http'
import { config } from '../config/index.js'

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()

function normalizeAddress(value: string): string {
  return value.trim().replace(/^::ffff:/, '')
}

function trustedProxyEnabled(): boolean {
  const raw = config.trustProxy.trim().toLowerCase()
  if (!raw) return false
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'always'
}

/**
 * 默认只使用直连地址；只有显式设置 TRUST_PROXY 后才读取 X-Forwarded-For。
 * 多代理层级时取最左侧第 1 个不可信地址（由最外层代理写入）。
 */
export function clientAddress(req: IncomingMessage): string {
  const direct = normalizeAddress(String(req.socket.remoteAddress ?? 'unknown'))
  if (!trustedProxyEnabled()) return direct
  const forwarded = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map(normalizeAddress)
    .filter(Boolean)
  return forwarded[0] ?? direct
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

