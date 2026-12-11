import { db } from './database.js'

export interface AudioFingerprintRecord {
  platform: string
  fingerprint: string
  songKeys: string[]
  totalBytes: number | null
  blocked: boolean
  firstSeen: string
  lastSeen: string
}

interface AudioFingerprintRow {
  platform: string
  fingerprint: string
  song_keys: string
  total_bytes: number | null
  blocked: number
  first_seen: string
  last_seen: string
}

function parseSongKeys(value: string): string[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function loadAudioFingerprints(limit = 5000): AudioFingerprintRecord[] {
  const rows = db().prepare(`
    SELECT platform, fingerprint, song_keys, total_bytes, blocked, first_seen, last_seen
    FROM audio_fingerprints
    ORDER BY last_seen DESC
    LIMIT ?
  `).all(Math.max(1, Number(limit) || 5000)) as unknown as AudioFingerprintRow[]
  return rows.map(row => ({
    platform: row.platform,
    fingerprint: row.fingerprint,
    songKeys: parseSongKeys(row.song_keys),
    totalBytes: row.total_bytes ?? null,
    blocked: Boolean(row.blocked),
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
  }))
}

export function upsertAudioFingerprint(record: AudioFingerprintRecord): void {
  db().prepare(`
    INSERT INTO audio_fingerprints (
      platform, fingerprint, song_keys, song_count, total_bytes, blocked, first_seen, last_seen
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform, fingerprint) DO UPDATE SET
      song_keys = excluded.song_keys,
      song_count = excluded.song_count,
      total_bytes = excluded.total_bytes,
      blocked = excluded.blocked,
      last_seen = excluded.last_seen
  `).run(
    record.platform,
    record.fingerprint,
    JSON.stringify(record.songKeys),
    record.songKeys.length,
    record.totalBytes,
    record.blocked ? 1 : 0,
    record.firstSeen,
    record.lastSeen,
  )
}

export function pruneAudioFingerprints(cutoffIso: string, keep = 5000): void {
  db().prepare('DELETE FROM audio_fingerprints WHERE last_seen < ?').run(cutoffIso)
  if (keep > 0) {
    db().prepare(`
      DELETE FROM audio_fingerprints WHERE (platform, fingerprint) NOT IN (
        SELECT platform, fingerprint FROM audio_fingerprints ORDER BY last_seen DESC LIMIT ?
      )
    `).run(keep)
  }
}

export function clearAudioFingerprintRows(): void {
  db().exec('DELETE FROM audio_fingerprints')
}
