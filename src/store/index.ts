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
  clearRecords,
  pruneRecords,
  appendUpdate,
  listUpdates,
  pruneUpdates,
  clearUpdates,
  hasRecentStatus,
} from './records.js'

export { openDatabase, closeDatabase } from './database.js'

export async function initialize(): Promise<void> {
  const { initializeStore } = await import('./state.js')
  const { openDatabase } = await import('./database.js')
  await openDatabase()
  await initializeStore()
}
