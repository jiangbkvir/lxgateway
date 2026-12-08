import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const dataDir = process.argv[2]
const scenario = process.argv[3]
if (!dataDir || !scenario) throw new Error('缺少数据目录或场景参数')

function writeJson(file: string, value: unknown): Promise<void> {
  return fs.writeFile(file, JSON.stringify(value))
}

async function seed() {
  await fs.mkdir(dataDir, { recursive: true })
  await writeJson(path.join(dataDir, 'state.json'), {
    version: 2,
    admin: { username: 'admin', passwordHash: 'scrypt$salt$hash' },
    sourceToken: '{{SECRET_store-token}}',
    release: { tag: 'V1' },
    sources: [
      {
        key: 'a.js',
        fileName: 'a.js',
        category: '一般',
        name: 'A',
        enabled: true,
        platforms: {
          kw: { name: 'A', actions: ['musicUrl'], qualitys: ['128k'] },
        },
      },
    ],
    health: {},
    sessions: {},
  })
  await fs.writeFile(
    path.join(dataDir, 'records.ndjson'),
    JSON.stringify({
      id: 'legacy-record',
      time: new Date().toISOString(),
      source: 'kw',
      action: 'musicUrl',
      success: true,
      sourceKey: '一般/a.js/A',
      durationMs: 12,
      attempts: [],
    }) + '\n',
  )
  await fs.writeFile(
    path.join(dataDir, 'updates.ndjson'),
    JSON.stringify({
      time: new Date().toISOString(),
      status: 'success',
      release: 'V1',
    }) + '\n',
  )
}

async function seedRecordsOnly() {
  await fs.mkdir(dataDir, { recursive: true })
  await fs.writeFile(
    path.join(dataDir, 'records.ndjson'),
    JSON.stringify({
      id: 'keep-me',
      time: new Date().toISOString(),
      source: 'kw',
      success: false,
    }) + '\n',
  )
}

const store = await import(`${pathToFileURL(path.join(root, 'src/store/index.ts')).href}?scenario=${scenario}`)

if (scenario === 'migrate') await seed()
if (scenario === 'records-only') await seedRecordsOnly()

await store.initialize()
const state = await store.readState()
const result = {
  sourceToken: state.sourceToken,
  sources: state.sources.length,
  records: store.listRecords({}).length,
  updates: store.listUpdates().length,
  files: {
    state: await fs.stat(path.join(dataDir, 'state.json')).then(() => true).catch(() => false),
    records: await fs.stat(path.join(dataDir, 'records.ndjson')).then(() => true).catch(() => false),
    updates: await fs.stat(path.join(dataDir, 'updates.ndjson')).then(() => true).catch(() => false),
  },
}

store.closeDatabase()
console.log(JSON.stringify(result))
