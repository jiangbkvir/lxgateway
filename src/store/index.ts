export {
  readState,
  resetStateCache,
  updateState,
  ensureSourceToken,
  readRuntimeConfig,
  updateRuntimeConfig,
  updateStateHealth,
  hashPassword,
  verifyPassword,
  ensureAdmin,
  initializeStore,
} from './state.js'

export {
  appendRecord,
  listRecords,
  listRecordMetrics,
  recordStats,
  clearRecords,
  pruneRecords,
  appendUpdate,
  listUpdates,
  pruneUpdates,
  clearUpdates,
  hasRecentStatus,
} from './records.js'

export {
  loadAudioFingerprints,
  upsertAudioFingerprint,
  pruneAudioFingerprints,
  clearAudioFingerprintRows,
} from './fingerprints.js'

export { openDatabase, closeDatabase, isDatabaseReady } from './database.js'

export async function initialize(): Promise<void> {
  const { initializeStore } = await import('./state.js')
  const { openDatabase } = await import('./database.js')
  await openDatabase()
  await initializeStore()
}
