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
  client_ip: string | null
  client_type: string | null
  client_label: string | null
}

export interface RecordSourceStats {
  total: number
  success: number
  failed: number
  sourceCount: number
  uniqueIps: number
  uniqueUsers: number
}

export interface RecordMetricsRow {
  time: string
  success: boolean
  sourceKey: string | null
  clientIp: string | null
  clientType: string | null
  clientLabel: string | null
}

export interface RecordStats extends RecordSourceStats {
  all: RecordSourceStats
  clientTypes: Array<{ name: string; requests: number; ips: number; users: number }>
  sourceKeys: Array<{ name: string; requests: number; success: number; ips: number }>
  users: Array<{ name: string; type: string; requests: number; success: number; lastSeen: string }>
}

function clientUserKey(row: Pick<RecordMetricsRow, 'clientType' | 'clientLabel' | 'clientIp'>): string {
  const type = row.clientType?.trim() || 'unknown'
  const identity = row.clientIp?.trim() || row.clientLabel?.trim() || 'unknown'
  return `${type}:${identity}`
}

function sourceStats(rows: RecordMetricsRow[]): RecordSourceStats {
  const ips = new Set<string>()
  const users = new Set<string>()
  const keys = new Set<string>()
  let success = 0
  for (const row of rows) {
    if (row.success) success += 1
    const ip = row.clientIp?.trim() || ''
    if (ip) ips.add(ip)
    if (ip || row.clientLabel?.trim()) users.add(clientUserKey(row))
    if (row.sourceKey?.trim()) keys.add(row.sourceKey.trim())
  }
  return {
    total: rows.length,
    success,
    failed: rows.length - success,
    sourceCount: keys.size,
    uniqueIps: ips.size,
    uniqueUsers: users.size,
  }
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
    clientIp: row.client_ip ?? null,
    clientType: row.client_type ?? null,
    clientLabel: row.client_label ?? null,
  }
}

export function recordStats(records: RecordMetricsRow[]): RecordStats {
  const external = records.filter(row => row.clientType !== 'admin-test')
  const clientTypeMap = new Map<string, { requests: number; ips: Set<string>; users: Set<string> }>()
  const sourceKeyMap = new Map<string, { requests: number; success: number; ips: Set<string> }>()
  const userMap = new Map<string, { name: string; type: string; requests: number; success: number; lastSeen: string }>()

  for (const record of external) {
    const ip = record.clientIp?.trim() || ''
    const type = record.clientType?.trim() || 'unknown'
    const userKey = clientUserKey(record)
    const typeItem = clientTypeMap.get(type) ?? { requests: 0, ips: new Set<string>(), users: new Set<string>() }
    typeItem.requests += 1
    if (ip) typeItem.ips.add(ip)
    if (ip || record.clientLabel?.trim()) typeItem.users.add(userKey)
    clientTypeMap.set(type, typeItem)

    const sourceKey = record.sourceKey?.trim()
    if (sourceKey) {
      const sourceItem = sourceKeyMap.get(sourceKey) ?? { requests: 0, success: 0, ips: new Set<string>() }
      sourceItem.requests += 1
      if (record.success) sourceItem.success += 1
      if (ip) sourceItem.ips.add(ip)
      sourceKeyMap.set(sourceKey, sourceItem)
    }

    let user = userMap.get(userKey)
    if (!user) {
      user = {
        name: record.clientLabel && ip ? `${record.clientLabel} · ${ip}` : record.clientLabel || ip || '未知用户',
        type,
        requests: 0,
        success: 0,
        lastSeen: '',
      }
      userMap.set(userKey, user)
    }
    user.requests += 1
    if (record.success) user.success += 1
    if ((record.time ?? '') > user.lastSeen) user.lastSeen = record.time ?? ''
  }

  return {
    ...sourceStats(external),
    all: sourceStats(records),
    clientTypes: [...clientTypeMap.entries()]
      .map(([name, item]) => ({ name, requests: item.requests, ips: item.ips.size, users: item.users.size }))
      .sort((left, right) => right.requests - left.requests),
    sourceKeys: [...sourceKeyMap.entries()]
      .map(([name, item]) => ({ name, requests: item.requests, success: item.success, ips: item.ips.size }))
      .sort((left, right) => right.requests - left.requests),
    users: [...userMap.values()].sort((left, right) => right.requests - left.requests).slice(0, 100),
  }
}

export function appendRecord(entry: RecordEntry): void {
  db().prepare(`
    INSERT INTO records (
      request_id, time, source, action, quality, actual_quality, song, name, success,
      source_key, url_host, content_type, content_length, verified, cached,
      duration_ms, attempts, client_ip, client_type, client_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    entry.clientIp ?? null,
    entry.clientType ?? null,
    entry.clientLabel ?? null,
  )
}

export interface ListRecordsOptions {
  platform?: string
  result?: string
  keyword?: string
  limit?: number
}

function recordFilter({ platform = '', result = '', keyword = '' }: ListRecordsOptions): { clause: string; values: Array<string | number> } {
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
  return {
    clause: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export function listRecords({ limit = 500, ...options }: ListRecordsOptions = {}): RecordEntry[] {
  const { clause, values } = recordFilter(options)
  const sql = `
    SELECT * FROM records
    ${clause}
    ORDER BY row_id DESC
    LIMIT ?
  `
  values.push(Math.min(Math.max(Number(limit) || 500, 1), 1000))
  return (db().prepare(sql).all(...values) as unknown as RecordRow[]).map(publicRecord)
}

export function listRecordMetrics(options: ListRecordsOptions = {}): RecordMetricsRow[] {
  const { clause, values } = recordFilter(options)
  const rows = db().prepare(`
    SELECT time, success, source_key, client_ip, client_type, client_label
    FROM records
    ${clause}
    ORDER BY row_id DESC
  `).all(...values) as unknown as Array<{
    time: string
    success: number
    source_key: string | null
    client_ip: string | null
    client_type: string | null
    client_label: string | null
  }>
  return rows.map(row => ({
    time: row.time,
    success: Boolean(row.success),
    sourceKey: row.source_key,
    clientIp: row.client_ip,
    clientType: row.client_type,
    clientLabel: row.client_label,
  }))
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
