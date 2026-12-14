export interface ParsedBind {
  source: string
  destination: string
  mode: string
}

export function normalizeDestination(value: string): string {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return ''
  const normalized = trimmed.replace(/\/+$/, '')
  return normalized || '/'
}

function looksLikeMode(value: string): boolean {
  return Boolean(value) && !value.startsWith('/') && !value.startsWith('\\') && !value.includes('/') && !value.includes('\\')
}

export function parseBind(value: string): ParsedBind | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  const parts = raw.split(':')
  if (parts.length === 1) {
    const destination = normalizeDestination(parts[0])
    return destination ? { source: '', destination, mode: '' } : null
  }
  const last = parts[parts.length - 1]
  const hasMode = parts.length >= 3 && looksLikeMode(last)
  const destination = normalizeDestination(parts[hasMode ? parts.length - 2 : parts.length - 1])
  if (!destination) return null
  const source = parts.slice(0, hasMode ? -2 : -1).join(':')
  return { source, destination, mode: hasMode ? last : '' }
}

function bindScore(bind: ParsedBind): number {
  let score = 0
  if (bind.source) score += 2
  // 相对路径在 Docker API 中依赖守护进程工作目录，优先保留绝对路径。
  if (bind.source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(bind.source)) score += 2
  if (bind.mode) score += 1
  return score
}

// Docker 会同时在 HostConfig.Binds 和 Mounts 中返回同一个挂载点，且格式可能不同
// （是否带 :rw、相对路径或绝对路径）。按容器内目标路径去重，避免 Duplicate mount point。
export function dedupeBinds(binds: readonly string[]): string[] {
  const order: string[] = []
  const best = new Map<string, { raw: string; score: number }>()
  for (const raw of binds) {
    const parsed = parseBind(raw)
    if (!parsed) continue
    const candidate = { raw, score: bindScore(parsed) }
    const current = best.get(parsed.destination)
    if (!current) {
      order.push(parsed.destination)
      best.set(parsed.destination, candidate)
    } else if (candidate.score > current.score) {
      best.set(parsed.destination, candidate)
    }
  }
  return order.map(destination => best.get(destination)?.raw ?? '').filter(Boolean)
}
