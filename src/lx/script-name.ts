import crypto from 'node:crypto'

export interface ScriptIdentity {
  category?: string | null
  fileName?: string | null
  name?: string | null
}

const clean = (value: string): string => value
  .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
  .replace(/\.js$/i, '')
  .trim()
  .slice(0, 60) || 'script'

// 按 UTF-8 字节截断，避免超长中文名触发 ENAMETOOLONG（ext4/APFS 上限约 255 字节）。
function truncateBytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value) <= maxBytes) return value
  let result = ''
  let used = 0
  for (const char of value) {
    const size = Buffer.byteLength(char)
    if (used + size > maxBytes) break
    result += char
    used += size
  }
  return result
}

// musicScript 目录中的安全文件名：分类__文件名__名称.js，避免路径穿越与重名覆盖。
// 保留可读前缀，超出长度时追加短哈希，保证不同脚本不会因截断而互相覆盖。
export function persistentScriptName(item: ScriptIdentity): string {
  const identity = `${item.category ?? ''}/${item.fileName ?? ''}/${item.name ?? ''}`
  const base = `${clean(item.category ?? '')}__${clean(item.fileName ?? '')}__${clean(item.name ?? '')}`
  if (Buffer.byteLength(`${base}.js`) <= 180) return `${base}.js`
  const digest = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 8)
  return `${truncateBytes(base, 165)}~${digest}.js`
}
