import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { paths } from '../config/index.js'

export interface SelfUpdatePersistence {
  lastCheck: string | null
  lastSuccess: string | null
  lastError: string | null
  inProgress: { mode: string; startedAt: string; fromVersion: string | null; toVersion: string | null } | null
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

const FILE = path.join(path.dirname(paths.database), 'self-update.json')
const LOG_FILE = path.join(path.dirname(paths.database), 'self-update.log')

const empty: SelfUpdatePersistence = {
  lastCheck: null,
  lastSuccess: null,
  lastError: null,
  inProgress: null,
  history: [],
}

export async function readSelfUpdateState(): Promise<SelfUpdatePersistence> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE, 'utf8')) as Partial<SelfUpdatePersistence>
    return {
      lastCheck: parsed.lastCheck ?? empty.lastCheck,
      lastSuccess: parsed.lastSuccess ?? empty.lastSuccess,
      lastError: parsed.lastError ?? empty.lastError,
      inProgress: parsed.inProgress && typeof parsed.inProgress === 'object' ? parsed.inProgress : null,
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, 20) : [],
    }
  } catch {
    return { ...empty, history: [] }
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
