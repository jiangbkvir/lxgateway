import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { paths } from '../config/index.js'

let database: DatabaseSync | null = null

const schema = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  source_key TEXT PRIMARY KEY,
  script_key TEXT,
  file_name TEXT NOT NULL,
  category TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'auto',  -- 'auto' 表示自动导入，'custom' 表示自定义添加
  md5 TEXT NOT NULL DEFAULT '',       -- 自动下载音源的 MD5 校验值
  custom_key TEXT,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  homepage TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_platforms (
  source_key TEXT NOT NULL REFERENCES sources(source_key) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  actions TEXT NOT NULL,
  qualitys TEXT NOT NULL,
  PRIMARY KEY (source_key, platform)
);

CREATE TABLE IF NOT EXISTS health (
  source_key TEXT NOT NULL,
  platform TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  until TEXT,
  last_success TEXT,
  success_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  avg_ms INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (source_key, platform)
);

CREATE TABLE IF NOT EXISTS records (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  time TEXT NOT NULL,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  quality TEXT,
  actual_quality TEXT,
  song TEXT,
  name TEXT,
  success INTEGER NOT NULL,
  source_key TEXT,
  url_host TEXT,
  content_type TEXT,
  content_length INTEGER,
  verified INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL,
  attempts TEXT NOT NULL,
  client_ip TEXT,
  client_type TEXT,
  client_label TEXT
);

CREATE INDEX IF NOT EXISTS records_time_idx ON records(time DESC);
CREATE INDEX IF NOT EXISTS records_source_idx ON records(source, time DESC);

CREATE TABLE IF NOT EXISTS updates (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  status TEXT NOT NULL,
  release_tag TEXT,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audio_fingerprints (
  platform TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  song_keys TEXT NOT NULL DEFAULT '[]',
  song_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER,
  blocked INTEGER NOT NULL DEFAULT 0,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (platform, fingerprint)
);

CREATE INDEX IF NOT EXISTS updates_time_idx ON updates(time DESC);
CREATE INDEX IF NOT EXISTS audio_fingerprints_last_seen_idx ON audio_fingerprints(last_seen DESC);
`

export async function openDatabase(): Promise<DatabaseSync> {
  if (database) return database
  await fs.mkdir(path.dirname(paths.database), { recursive: true })
  database = new DatabaseSync(paths.database)
  database.exec(schema)
  const healthColumns = database.prepare('PRAGMA table_info(health)').all()
    .map(column => String((column as { name: unknown }).name))
  for (const [column, definition] of [
    ['success_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['fail_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['avg_ms', 'INTEGER NOT NULL DEFAULT 0'],
    ['score', 'REAL NOT NULL DEFAULT 0'],
  ]) {
    if (!healthColumns.includes(column)) database.exec(`ALTER TABLE health ADD COLUMN ${column} ${definition}`)
  }
  const recordColumns = database.prepare('PRAGMA table_info(records)').all()
    .map(column => String((column as { name: unknown }).name))
  for (const [column, definition] of [
    ['url_host', 'TEXT'],
    ['content_type', 'TEXT'],
    ['content_length', 'INTEGER'],
    ['verified', 'INTEGER NOT NULL DEFAULT 0'],
    ['cached', 'INTEGER NOT NULL DEFAULT 0'],
    ['actual_quality', 'TEXT'],
    ['client_ip', 'TEXT'],
    ['client_type', 'TEXT'],
    ['client_label', 'TEXT'],
  ]) {
    if (!recordColumns.includes(column)) database.exec(`ALTER TABLE records ADD COLUMN ${column} ${definition}`)
  }
  const fingerprintColumns = database.prepare('PRAGMA table_info(audio_fingerprints)').all()
    .map(column => String((column as { name: unknown }).name))
  if (!fingerprintColumns.includes('total_bytes')) {
    database.exec('ALTER TABLE audio_fingerprints ADD COLUMN total_bytes INTEGER')
  }
  // 迁移：为旧数据库添加 type 列，并根据 category 设置默认值
  try {
    const columns = database.prepare("PRAGMA table_info(sources)").all() as Array<{ name: string }>
    if (!columns.some(col => col.name === 'type')) {
      database.exec("ALTER TABLE sources ADD COLUMN type TEXT NOT NULL DEFAULT 'auto'")
      // 自定义音源在旧版本中使用 category='自定义'
      database.exec("UPDATE sources SET type = 'custom' WHERE category = '自定义'")
    }
    if (!columns.some(col => col.name === 'md5')) {
      database.exec("ALTER TABLE sources ADD COLUMN md5 TEXT NOT NULL DEFAULT ''")
    }
  } catch (error) {
    console.warn('[db] 迁移 type 列失败:', (error as Error).message)
  }
  database.exec('DROP TABLE IF EXISTS platform_order')
  return database
}

export function db(): DatabaseSync {
  if (!database) throw new Error('database not initialized')
  return database
}

export function isDatabaseReady(): boolean {
  return database !== null
}

export function closeDatabase() {
  database?.close()
  database = null
}

export function transaction<T>(fn: (connection: DatabaseSync) => T): T {
  const connection = db()
  connection.exec('BEGIN IMMEDIATE')
  try {
    const result = fn(connection)
    connection.exec('COMMIT')
    return result
  } catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
}

export function getSetting<T = unknown>(connection: DatabaseSync, key: string, fallback: T | null = null): T | null {
  const row = connection.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

export function setSetting(connection: DatabaseSync, key: string, value: unknown): void {
  connection.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, JSON.stringify(value))
}

export function deleteSetting(connection: DatabaseSync, key: string): void {
  connection.prepare('DELETE FROM settings WHERE key = ?').run(key)
}
