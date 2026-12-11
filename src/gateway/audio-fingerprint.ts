import crypto from 'node:crypto'
import { isDatabaseReady } from '../store/database.js'
import {
  clearAudioFingerprintRows,
  loadAudioFingerprints,
  pruneAudioFingerprints,
  upsertAudioFingerprint,
} from '../store/fingerprints.js'

export const FINGERPRINT_BYTES = 32768
export const MIN_FINGERPRINT_BYTES = 4096

const SONG_THRESHOLD = 3
const TTL_MS = 30 * 86400000
const MAX_ENTRIES = 5000
const MAX_SONG_KEYS = 20
const MAX_TAG_SIZE = 16 * 1024 * 1024
const TOUCH_INTERVAL_MS = 3600000

export interface AudioFingerprintContext {
  platform: string
  fingerprint: string
  totalBytes: number | null
  songKey?: string
  song?: string
}

export interface AudioFingerprintDecision {
  blocked: boolean
  songCount: number
  justBlocked: boolean
}

interface RegistryEntry {
  platform: string
  fingerprint: string
  songKeys: string[]
  totalBytes: number | null
  blocked: boolean
  firstSeen: string
  lastSeen: string
}

const registry = new Map<string, RegistryEntry>()
let loadedFromDatabase = false

function registryKey(platform: string, fingerprint: string): string {
  return `${platform}\u0000${fingerprint}`
}

function payloadOffsetOf(body: Buffer): number {
  if (body.length >= 10 && body.subarray(0, 3).toString('latin1') === 'ID3') {
    const size = ((body[6] & 0x7f) << 21) | ((body[7] & 0x7f) << 14) | ((body[8] & 0x7f) << 7) | (body[9] & 0x7f)
    if (size > MAX_TAG_SIZE) return 0
    const footer = (body[5] & 0x10) !== 0 ? 10 : 0
    return 10 + size + footer
  }
  if (body.length >= 8 && body.subarray(0, 4).toString('latin1') === 'fLaC') {
    let offset = 4
    while (offset + 4 <= body.length) {
      const header = body.readUInt32BE(offset)
      const last = (header & 0x80000000) !== 0
      const length = header & 0x00ffffff
      offset += 4 + length
      if (offset > MAX_TAG_SIZE) return body.length
      if (last) break
    }
    return offset
  }
  return 0
}

export function audioPayloadOffset(body: Buffer): number {
  return payloadOffsetOf(body)
}

export function fingerprintAudioPayload(payload: Buffer): string | null {
  if (payload.length < MIN_FINGERPRINT_BYTES) return null
  return crypto.createHash('sha256').update(payload.subarray(0, FINGERPRINT_BYTES)).digest('hex')
}

function ensureLoaded(): void {
  if (loadedFromDatabase || !isDatabaseReady()) return
  loadedFromDatabase = true
  try {
    const cutoff = Date.now() - TTL_MS
    for (const row of loadAudioFingerprints(MAX_ENTRIES)) {
      const lastSeen = Date.parse(row.lastSeen)
      if (Number.isFinite(lastSeen) && lastSeen < cutoff) continue
      registry.set(registryKey(row.platform, row.fingerprint), {
        platform: row.platform,
        fingerprint: row.fingerprint,
        songKeys: row.songKeys.slice(0, MAX_SONG_KEYS),
        totalBytes: row.totalBytes ?? null,
        blocked: row.blocked,
        firstSeen: row.firstSeen,
        lastSeen: row.lastSeen,
      })
    }
    pruneAudioFingerprints(new Date(cutoff).toISOString(), MAX_ENTRIES)
  } catch (error) {
    console.warn('[fingerprint] 读取指纹库失败:', (error as Error).message)
  }
}

function persist(entry: RegistryEntry): void {
  if (!isDatabaseReady()) return
  try {
    upsertAudioFingerprint({
      platform: entry.platform,
      fingerprint: entry.fingerprint,
      songKeys: entry.songKeys,
      totalBytes: entry.totalBytes,
      blocked: entry.blocked,
      firstSeen: entry.firstSeen,
      lastSeen: entry.lastSeen,
    })
  } catch (error) {
    console.warn('[fingerprint] 写入指纹库失败:', (error as Error).message)
  }
}

function trimRegistry(): void {
  if (registry.size <= MAX_ENTRIES) return
  const overflow = registry.size - MAX_ENTRIES
  const oldest = [...registry.entries()]
    .sort((left, right) => Date.parse(left[1].lastSeen) - Date.parse(right[1].lastSeen))
    .slice(0, overflow)
  for (const [key] of oldest) registry.delete(key)
}

export function checkAudioFingerprint(context: AudioFingerprintContext): AudioFingerprintDecision {
  ensureLoaded()
  const platform = String(context.platform ?? '').trim()
  const fingerprint = String(context.fingerprint ?? '').trim()
  const totalBytes = Number.isFinite(context.totalBytes) ? Number(context.totalBytes) : null
  if (!platform || !fingerprint) return { blocked: false, songCount: 0, justBlocked: false }

  const key = registryKey(platform, fingerprint)
  const now = new Date()
  const nowIso = now.toISOString()
  const songKey = String(context.songKey ?? '').trim().slice(0, 200)
  let entry = registry.get(key)

  if (entry && entry.totalBytes != null && totalBytes != null && entry.totalBytes !== totalBytes) {
    return { blocked: false, songCount: entry.songKeys.length, justBlocked: false }
  }

  if (entry?.blocked) {
    if (now.getTime() - Date.parse(entry.lastSeen) > TOUCH_INTERVAL_MS) {
      entry.lastSeen = nowIso
      persist(entry)
    }
    return { blocked: true, songCount: entry.songKeys.length, justBlocked: false }
  }

  if (!entry) {
    entry = {
      platform,
      fingerprint,
      songKeys: songKey ? [songKey] : [],
      totalBytes,
      blocked: false,
      firstSeen: nowIso,
      lastSeen: nowIso,
    }
    registry.set(key, entry)
    trimRegistry()
    persist(entry)
    return { blocked: false, songCount: entry.songKeys.length, justBlocked: false }
  }

  const touch = now.getTime() - Date.parse(entry.lastSeen) > TOUCH_INTERVAL_MS
  let changed = touch
  if (entry.totalBytes == null && totalBytes != null) {
    entry.totalBytes = totalBytes
    changed = true
  }
  if (songKey && !entry.songKeys.includes(songKey) && entry.songKeys.length < MAX_SONG_KEYS) {
    entry.songKeys.push(songKey)
    changed = true
  }
  const justBlocked = !entry.blocked && entry.songKeys.length >= SONG_THRESHOLD
  if (justBlocked) {
    entry.blocked = true
    changed = true
  }
  if (touch) entry.lastSeen = nowIso
  if (changed) persist(entry)

  if (justBlocked) {
    console.warn(
      '[fingerprint] 检测到平台固定提示音 platform=%s songs=%d fingerprint=%s song=%s',
      platform,
      entry.songKeys.length,
      fingerprint.slice(0, 12),
      String(context.song ?? '').slice(0, 80),
    )
  }

  return { blocked: entry.blocked, songCount: entry.songKeys.length, justBlocked }
}

export function clearAudioFingerprints(): void {
  registry.clear()
  loadedFromDatabase = false
  if (!isDatabaseReady()) return
  try {
    clearAudioFingerprintRows()
  } catch (error) {
    console.warn('[fingerprint] 清空指纹库失败:', (error as Error).message)
  }
}
