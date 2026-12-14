import crypto from 'node:crypto'
import { config } from '../config/index.js'
import { db } from './database.js'
import type { RecordEntry, ResolveAttempt, UpdateRecord } from '../types.js'

interface RecordRow {
  request_id: string
  time: string
  source: string
  action: string
  quality: string | null
  actual_quality: string | null
  song: string | null
  name: string | null
  success: number
  source_key: string | null
  url_host: string | null
  content_type: string | null
  content_length: number | null
  verified: number
  cached: number
  duration_ms: number
  attempts: string
}

function parseAttempts(value: string): ResolveAttempt[] {
  try {
    return JSON.parse(value) as ResolveAttempt[]
  } catch {
    return []
  }
}

function publicRecord(row: RecordRow): RecordEntry {
  return {
    id: row.request_id,
    time: row.time,
    source: row.source,
    action: row.action,
    quality: row.quality,
    actualQuality: row.actual_quality,
    song: row.song,
    name: row.name,
    success: Boolean(row.success),
    sourceKey: row.source_key,
    urlHost: row.url_host ?? '',
    contentType: row.content_type ?? '',
    contentLength: row.content_length ?? null,
    verified: Boolean(row.verified),
    cached: Boolean(row.cached),
    durationMs: row.duration_ms,
    attempts: parseAttempts(row.attempts),
  }
}

export function appendRecord(entry: RecordEntry): void {
  db().prepare(`
    INSERT INTO records (
      request_id, time, source, action, quality, actual_quality, song, name, success,
      source_key, url_host, content_type, content_length, verified, cached,
      duration_ms, attempts
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(entry.id ?? crypto.randomUUID()),
    String(entry.time ?? new Date().toISOString()),
    String(entry.source ?? ''),
    String(entry.action ?? 'musicUrl'),
    entry.quality ?? null,
    entry.actualQuality ?? null,
    entry.song ?? null,
    entry.name ?? null,
    entry.success ? 1 : 0,
    entry.sourceKey ?? null,
    entry.urlHost ?? null,
    entry.contentType ?? null,
    entry.contentLength ?? null,
    entry.verified ? 1 : 0,
    entry.cached ? 1 : 0,
    Number(entry.durationMs ?? 0),
    JSON.stringify(entry.attempts ?? []),
  )
}

export interface ListRecordsOptions {
  platform?: string
  result?: string
  keyword?: string
  limit?: number
}

export function listRecords({ platform = '', result = '', keyword = '', limit = 500 }: ListRecordsOptions = {}): RecordEntry[] {
  const conditions: string[] = []
  const values: Array<string | number> = []
  if (platform) {
    conditions.push('source = ?')
    values.push(platform)
  }
  if (result === 'success') conditions.push('success = 1')
  if (result === 'failed') conditions.push('success = 0')
  if (keyword) {
    conditions.push('(request_id LIKE ? OR source LIKE ? OR COALESCE(song, \'\') LIKE ? OR COALESCE(name, \'\') LIKE ? OR attempts LIKE ?)')
    const needle = `%${keyword}%`
    values.push(needle, needle, needle, needle, needle)
  }
  const sql = `
    SELECT * FROM records
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY row_id DESC
    LIMIT ?
  `
  values.push(Math.min(Math.max(Number(limit) || 500, 1), 1000))
  return (db().prepare(sql).all(...values) as unknown as RecordRow[]).map(publicRecord)
}

export function clearRecords(): void {
  db().exec('DELETE FROM records')
}

export function pruneRecords(maxAgeDays = config.maxRecordAgeDays, keep = 0): void {
  const cutoff = new Date(Date.now() - maxAgeDays * 86400000).toISOString()
  db().prepare('DELETE FROM records WHERE time < ?').run(cutoff)
  if (keep > 0) {
    db().prepare(`
      DELETE FROM records WHERE row_id NOT IN (
        SELECT row_id FROM records ORDER BY row_id DESC LIMIT ?
      )
    `).run(keep)
  }
}

export function appendUpdate(entry: UpdateRecord): void {
  db().prepare(`
    INSERT INTO updates (time, status, release_tag, payload) VALUES (?, ?, ?, ?)
  `).run(
    String(entry.time ?? new Date().toISOString()),
    String(entry.status ?? 'success'),
    entry.release ?? null,
    JSON.stringify(entry),
  )
}

export function clearUpdates(): void {
  db().exec('DELETE FROM updates')
}

export function hasRecentStatus(status: string, release: string, sinceIso: string): boolean {
  const row = db().prepare(`
    SELECT 1 FROM updates WHERE status = ? AND release_tag = ? AND time >= ? LIMIT 1
  `).get(status, release, sinceIso)
  return Boolean(row)
}

export function listUpdates(limit = 200): UpdateRecord[] {
  const rows = db().prepare('SELECT payload FROM updates ORDER BY row_id DESC LIMIT ?')
    .all(Math.min(Math.max(Number(limit) || 200, 1), 1000)) as unknown as Array<{ payload: string }>
  return rows.map(row => {
      try {
        return JSON.parse(row.payload) as UpdateRecord
      } catch {
        return { time: '', status: 'unknown' }
      }
    })
}

export function pruneUpdates(maxAgeDays = config.maxRecordAgeDays, keep = 0): void {
  const cutoff = new Date(Date.now() - maxAgeDays * 86400000).toISOString()
  db().prepare('DELETE FROM updates WHERE time < ?').run(cutoff)
  if (keep > 0) {
    db().prepare(`
      DELETE FROM updates WHERE row_id NOT IN (
        SELECT row_id FROM updates ORDER BY row_id DESC LIMIT ?
      )
    `).run(keep)
  }
}
