import fs from 'node:fs/promises'
import vm from 'node:vm'
import crypto from 'node:crypto'

const fileCache = new Map<string, string>()
const compiledCache = new Map<string, vm.Script>()

const hash = (value: string): string => crypto.createHash('sha256').update(value).digest('hex')

const compact = <K, V>(map: Map<K, V>): void => {
  while (map.size > 64) {
    const key = map.keys().next().value
    if (key === undefined) break
    map.delete(key)
  }
}

export async function loadCachedScript(file: string): Promise<string> {
  const cached = fileCache.get(file)
  if (cached) return cached
  const code = await fs.readFile(file, 'utf8')
  fileCache.set(file, code)
  compact(fileCache)
  return code
}

export function getCompiledScript(code: string, filename = 'source.js'): vm.Script {
  const key = `${hash(code)}|${filename}`
  const cached = compiledCache.get(key)
  if (cached) return cached
  const compiled = new vm.Script(code, { filename })
  compiledCache.set(key, compiled)
  compact(compiledCache)
  return compiled
}

export function invalidateScriptCache(): void {
  fileCache.clear()
  compiledCache.clear()
}

export function getScriptCacheStats(): { files: number; compiled: number } {
  return { files: fileCache.size, compiled: compiledCache.size }
}
