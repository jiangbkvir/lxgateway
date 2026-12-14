import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { paths } from '../config/index.js'

export interface SelfUpdatePersistence {
  lastCheck: string | null
  lastSuccess: string | null
  lastError: string | null
  inProgress: { mode: string; startedAt: string; fromVersion: string | null; toVersion: string | null } | null
  latest: CachedReleaseInfo | null
  history: Array<{
    time: string
    fromVersion: string | null
    toVersion: string | null
    fromImage: string | null
    toImage: string | null
    ok: boolean
    error: string | null
    rolledBack: boolean
  }>
}

export interface CachedReleaseInfo {
  version: string | null
  tag: string | null
  name: string | null
  url: string | null
  body: string | null
  publishedAt: string | null
  checkedAt: string
}

const FILE = path.join(path.dirname(paths.database), 'self-update.json')
const LOG_FILE = path.join(path.dirname(paths.database), 'self-update.log')

const empty: SelfUpdatePersistence = {
  lastCheck: null,
  lastSuccess: null,
  lastError: null,
  inProgress: null,
  latest: null,
  history: [],
}

export function normalizeCachedRelease(value: unknown): CachedReleaseInfo | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const version = record.version ? String(record.version).trim().slice(0, 80) : ''
  const checkedAt = record.checkedAt ? String(record.checkedAt).trim().slice(0, 40) : ''
  if (!version || !checkedAt) return null
  const rawUrl = typeof record.url === 'string' ? record.url.trim() : ''
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl.slice(0, 500) : null
  const rawBody = typeof record.body === 'string' ? record.body : ''
  return {
    version,
    tag: record.tag ? String(record.tag).trim().slice(0, 80) : null,
    name: record.name ? String(record.name).trim().slice(0, 200) : null,
    url,
    body: rawBody.trim() ? rawBody.slice(0, 4000) : null,
    publishedAt: record.publishedAt ? String(record.publishedAt).trim().slice(0, 40) : null,
    checkedAt,
  }
}

export async function readSelfUpdateState(): Promise<SelfUpdatePersistence> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE, 'utf8')) as Partial<SelfUpdatePersistence>
    return {
      lastCheck: parsed.lastCheck ?? empty.lastCheck,
      lastSuccess: parsed.lastSuccess ?? empty.lastSuccess,
      lastError: parsed.lastError ?? empty.lastError,
      inProgress: parsed.inProgress && typeof parsed.inProgress === 'object' ? parsed.inProgress : null,
      latest: normalizeCachedRelease(parsed.latest),
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, 20) : [],
    }
  } catch {
    return { ...empty, latest: null, history: [] }
  }
}

async function writeSelfUpdateState(state: SelfUpdatePersistence): Promise<void> {
  await fs.mkdir(path.dirname(FILE), { recursive: true })
  const temp = `${FILE}.${process.pid}.tmp`
  await fs.writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 })
  await fs.rename(temp, FILE)
}

export async function updateSelfUpdateState(mutate: (draft: SelfUpdatePersistence) => void): Promise<SelfUpdatePersistence> {
  const current = await readSelfUpdateState()
  mutate(current)
  await writeSelfUpdateState(current)
  return current
}

export interface UpdateLogLine {
  time: string
  level: string
  message: string
}

export function appendUpdateLog(level: string, message: string): void {
  const line: UpdateLogLine = { time: new Date().toISOString(), level, message }
  try {
    fsSync.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
    fsSync.appendFileSync(LOG_FILE, `${JSON.stringify(line)}\n`)
  } catch {}
}

export async function readUpdateLogs(limit = 200): Promise<UpdateLogLine[]> {
  try {
    const text = await fs.readFile(LOG_FILE, 'utf8')
    const lines = text.split('\n').filter(Boolean)
    const parsed: UpdateLogLine[] = []
    for (const line of lines.slice(-limit)) {
      try {
        const value = JSON.parse(line) as Partial<UpdateLogLine>
        parsed.push({
          time: String(value.time ?? ''),
          level: String(value.level ?? 'info'),
          message: String(value.message ?? ''),
        })
      } catch {}
    }
    return parsed
  } catch {
    return []
  }
}
