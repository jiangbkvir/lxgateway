import './env.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Platform, RuntimeConfig } from '../types.js'

export const UPSTREAM_REPO = 'guoyue2010/lxmusic-'
export const UPSTREAM_REPO_URL = `https://github.com/${UPSTREAM_REPO}`
export const DEFAULT_GITHUB_API_URL = `https://api.github.com/repos/${UPSTREAM_REPO}`
export const PROJECT_AUTHOR = 'jiangbkvir'
export const DEFAULT_IMAGE_REPOSITORY = 'jiangbkvir/lxgateway'
export const GHCR_IMAGE_REPOSITORY = 'ghcr.io/jiangbkvir/lxgateway'
// 网关自身的更新来源仓库，用于检查 GitHub Release 并拉取对应镜像。
export const GATEWAY_REPO = process.env.GATEWAY_REPO?.trim() || 'jiangbkvir/lxgateway'
export const GATEWAY_REPO_URL = `https://github.com/${GATEWAY_REPO}`
export const DEFAULT_GATEWAY_API_URL = `https://api.github.com/repos/${GATEWAY_REPO}`

const githubApiPattern = /^https?:\/\/api\.github\.com\/(?:repos\/)?([^/]+)\/([^/]+?)\/?$/i

export function normalizeGithubApiUrl(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return DEFAULT_GITHUB_API_URL
  if (/^[\w.-]+\/[\w.-]+$/.test(raw)) return `https://api.github.com/repos/${raw}`

  const githubCom = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/i.exec(raw)
  if (githubCom) return `https://api.github.com/repos/${githubCom[1]}/${githubCom[2]}`

  const api = githubApiPattern.exec(raw)
  if (api) return `https://api.github.com/repos/${api[1]}/${api[2]}`
  return raw.replace(/\/+$/, '')
}

const integer = (name: string, fallback: number, min = 1): number => {
  const value = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(value) && value >= min ? value : fallback
}

export const config = {
  host: process.env.HOST ?? '127.0.0.1',
  port: integer('PORT', 3000, 1),
  publicOrigin: process.env.PUBLIC_ORIGIN?.trim().replace(/\/+$/, '') || '',
  trustProxy: process.env.TRUST_PROXY?.trim() || '',
  dataDir: path.resolve(process.env.DATA_DIR ?? path.join(process.cwd(), 'data')),
  adminPassword: process.env.ADMIN_PASSWORD ?? '',
  // 可选：GitHub 未认证请求限流很低（60 次/小时），配置 token 可稳定拉取 release。
  githubToken: process.env.GITHUB_TOKEN ?? '',
  githubApiUrl: normalizeGithubApiUrl(process.env.GITHUB_API_URL ?? DEFAULT_GITHUB_API_URL),
  downloadProxyTemplate: '',
  syncIntervalHours: 6,
  syncOnStart: true,
  requestTimeoutMs: 15000,
  initTimeoutMs: integer('INIT_TIMEOUT_MS', 5000, 500),
  cacheTtlSeconds: 120,
  // 兼容旧配置字段；返回播放地址前始终强制校验真实音频内容，无法关闭。
  verifyPlayback: true,
  verifyTimeoutMs: 5000,
  mediaProxy: true,
  cooldownSeconds: 300,
  failureThreshold: 3,
  resolveBudgetMs: 22000,
  maxParallelCandidates: 2,
  hedgeDelayMs: 350,
  healthScoreHalfLifeHours: 72,
  maxRecordAgeDays: 30,
  maxRecordRows: 50000,
  sessionTtlMs: integer('SESSION_TTL_HOURS', 168, 1) * 3600000,
  publicDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public'),
}

export const paths = {
  database: path.join(config.dataDir, 'lxgateway.db'),
  legacyState: path.join(config.dataDir, 'state.json'),
  legacyRecords: path.join(config.dataDir, 'records.ndjson'),
  legacyUpdates: path.join(config.dataDir, 'updates.ndjson'),
  scripts: path.join(config.dataDir, 'scripts'),
  custom: path.join(config.dataDir, 'custom'),
  // 下载到的音源脚本持久化目录：不随 release 快照清理，Docker 中单独挂载即可长期保存。
  musicScript: path.resolve(process.env.MUSIC_SCRIPT_DIR ?? path.join(config.dataDir, 'musicScript')),
}

// 常用 GitHub 下载代理，一行一个；按顺序轮询，靠前的优先。
export const DOWNLOAD_PROXY_PRESETS = [
  'https://gh-proxy.com/{url}',
  'https://ghfast.top/{url}',
  'https://ghproxy.net/{url}',
  'https://github.moeyy.xyz/{url}',
  'https://ghproxy.homeboyc.cn/{url}',
  'https://ghproxy.cc/{url}',
  'https://gh.llkk.cc/{url}',
  'https://ghproxy.cfd/{url}',
] as const

const LEGACY_DOWNLOAD_PROXY_TEMPLATE = [
  'https://gh-proxy.com/{url}',
  'https://ghproxy.net/{url}',
  'https://github.moeyy.xyz/{url}',
  'https://ghfast.top/{url}',
].join('\n')

const normalizeProxyTemplate = (value: unknown): string => String(value ?? '')
  .split(/\r?\n/)
  .map(line => line.trim())
  .filter(Boolean)
  .join('\n')

export function upgradeDownloadProxyTemplate(value: unknown): string {
  const text = normalizeProxyTemplate(value)
  if (!text) return text
  return text === normalizeProxyTemplate(LEGACY_DOWNLOAD_PROXY_TEMPLATE)
    ? DOWNLOAD_PROXY_PRESETS.join('\n')
    : text
}

export const runtimeDefaults = {
  syncIntervalHours: 6,
  syncOnStart: true,
  sourceName: 'LX 音源聚合网关',
  sourceOrigin: '',
  lanOrigin: '',
  obfuscateSource: false,
  githubApiUrl: DEFAULT_GITHUB_API_URL,
  githubToken: config.githubToken,
  downloadProxyTemplate: DOWNLOAD_PROXY_PRESETS.join('\n'),
  cacheTtlSeconds: 120,
  verifyPlayback: true,
  verifyTimeoutMs: 5000,
  mediaProxy: true,
  cooldownSeconds: 300,
  failureThreshold: 3,
  resolveBudgetMs: 22000,
  requestTimeoutMs: 15000,
  maxParallelCandidates: 2,
  hedgeDelayMs: 350,
  alwaysHighestQuality: true,
  healthScoreHalfLifeHours: 72,
  maxRecordAgeDays: 30,
  maxRecordRows: 50000,
} satisfies RuntimeConfig

export const platformOrder = ['kw', 'kg', 'tx', 'wy', 'mg', 'xm', 'qs', 'bili', 'ytb', 'sd', 'joox', 'local'] as const

export const platformDisplayNames: Record<Platform, string> = {
  kw: '酷我音乐',
  kg: '酷狗音乐',
  tx: 'QQ音乐',
  wy: '网易云音乐',
  mg: '咪咕音乐',
  xm: '虾米音乐',
  qs: '汽水音乐',
  bili: '哔哩哔哩',
  ytb: 'YouTube',
  sd: '汽水音乐（兼容）',
  joox: 'JOOX',
  local: '本地音乐',
}

export const platformLabels: Record<Platform, string> = Object.fromEntries(
  platformOrder.map(platform => [platform, platformDisplayNames[platform] ?? platform]),
) as Record<Platform, string>

export const platformReferers: Record<Exclude<Platform, 'local'>, string> = {
  kw: 'https://www.kuwo.cn/',
  kg: 'https://www.kugou.com/',
  tx: 'https://y.qq.com/',
  wy: 'https://music.163.com/',
  mg: 'https://music.migu.cn/',
  xm: 'https://www.xiami.com/',
  qs: 'https://qishui.douyin.com/',
  bili: 'https://www.bilibili.com/',
  ytb: 'https://www.youtube.com/',
  sd: 'https://qishui.douyin.com/',
  joox: 'https://www.joox.com/',
}

export const playbackUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
export const standardQualitys = ['128k', '320k', 'flac', 'flac24bit'] as const
export const defaultAdminUser = 'lxgateway'
export const defaultAdminPassword = 'lxgateway'
