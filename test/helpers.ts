import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export interface ServerLogs {
  stdout: string
  stderr: string
}

export type TestServer = ChildProcessByStdio<null, Readable, Readable> & { testLogs: ServerLogs }

export async function tempDataDir(prefix = 'lxgateway-test-'): Promise<string> {
  return fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', prefix))
}

export async function waitFor(url: string, timeout = 20000): Promise<Response> {
  const deadline = Date.now() + timeout
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return response
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`服务启动超时: ${url} (${lastError instanceof Error ? lastError.message : String(lastError ?? '')})`)
}

export function startServer({ dataDir, port, env = {} }: { dataDir: string; port: number; env?: Record<string, string | undefined> }): TestServer {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/http/server.ts')], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SYNC_ON_START: 'false',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs: ServerLogs = { stdout: '', stderr: '' }
  child.stdout.on('data', chunk => { logs.stdout += chunk.toString() })
  child.stderr.on('data', chunk => { logs.stderr += chunk.toString() })
  const server = child as TestServer
  server.testLogs = logs
  return server
}

export function readDatabase(dataDir: string) {
  const database = new DatabaseSync(path.join(dataDir, 'lxgateway.db'))
  try {
    return {
      setting: (key: string): unknown => {
        const row = database.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
        return row ? JSON.parse(row.value) : null
      },
      sources: () => database.prepare('SELECT * FROM sources').all(),
      close: () => database.close(),
    }
  } catch (error) {
    database.close()
    throw error
  }
}

export async function login(baseUrl: string, password = '{{SECRET_lxgateway-test-password}}'): Promise<{
  response: Response
  body: { csrf?: string; [key: string]: unknown }
  csrf: string
  cookie: string
}> {
  const response = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'lxgateway', password }),
  })
  const cookies = response.headers.getSetCookie?.() ?? []
  const body = await response.json() as { csrf?: string; [key: string]: unknown }
  return {
    response,
    body,
    csrf: body.csrf ?? '',
    cookie: cookies.map(value => value.split(';')[0]).join('; '),
  }
}
