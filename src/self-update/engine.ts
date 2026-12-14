import { DEFAULT_IMAGE_REPOSITORY, GHCR_IMAGE_REPOSITORY, DEFAULT_GATEWAY_API_URL, config } from '../config/index.js'
import { readRuntimeConfig } from '../store/index.js'
import {
  currentAppVersion,
  isDevBuild,
  isNewerVersion,
  semverTag,
} from './version.js'
import {
  createContainer,
  dockerSocketHostPath,
  inspectContainer,
  inspectSelfContainer,
  isDockerSocketAvailable,
  listContainers,
  pullImage,
  removeContainer,
  startContainer,
} from './docker.js'
import {
  appendUpdateLog,
  readSelfUpdateState,
  readUpdateLogs,
  updateSelfUpdateState,
  type CachedReleaseInfo,
  type SelfUpdatePersistence,
} from './store.js'
import type { DockerContainer } from './docker.js'
import { encodePlan, type UpdatePlan } from './plan.js'
import { dedupeBinds, parseBind } from './binds.js'

export interface LatestCheck {
  version: string | null
  tag: string | null
  name: string | null
  url: string | null
  body: string | null
  publishedAt: string | null
  checkedAt: string
  current: string
  updateAvailable: boolean
  error?: string | null
}

export interface SelfUpdateEngine {
  currentVersion: string
  latest: LatestCheck | null
  running: boolean
  pending: SelfUpdatePersistence['inProgress']
  dockerAvailable: boolean
  lastSuccess: string | null
  lastError: string | null
  history: SelfUpdatePersistence['history']
  logs: Array<{ time: string; level: string; message: string }>
}

const CHECK_CACHE_MS = 5 * 60 * 1000
// 更新助手异常退出时 inProgress 可能残留，超过该时长视为陈旧状态。
const STALE_PROGRESS_MS = 15 * 60 * 1000

let checkCache: LatestCheck | null = null
let checkCachedAt = 0
let updatingPromise: Promise<{ ok: boolean; error?: string }> | null = null
let progressLines: Array<{ time: string; level: string; message: string }> = []

const nowIso = (): string => new Date().toISOString()

function toCachedRelease(latest: LatestCheck): CachedReleaseInfo {
  return {
    version: latest.version,
    tag: latest.tag,
    name: latest.name,
    url: latest.url,
    body: latest.body,
    publishedAt: latest.publishedAt,
    checkedAt: latest.checkedAt,
  }
}

function latestFromCached(cached: CachedReleaseInfo | null, current: string): LatestCheck | null {
  if (!cached) return null
  return {
    ...cached,
    current,
    updateAvailable: !isDevBuild(current) && isNewerVersion(cached.version, current),
    error: null,
  }
}

function isPendingFresh(pending: SelfUpdatePersistence['inProgress']): boolean {
  if (!pending) return false
  const started = Date.parse(pending.startedAt)
  if (!Number.isFinite(started)) return false
  return Date.now() - started < STALE_PROGRESS_MS
}

function appendProgress(level: 'info' | 'warn' | 'error', message: string): void {
  progressLines.push({ time: nowIso(), level, message })
  if (progressLines.length > 200) progressLines = progressLines.slice(-200)
  appendUpdateLog(level, message)
}

function formatImage(repository: string, version: string): string {
  return `${repository}:${version}`
}

function normalizeTag(value: unknown): string | null {
  return semverTag(value) ?? (value ? String(value).replace(/^v/i, '') : null)
}

async function fetchLatestReleaseInfo(force = false): Promise<LatestCheck> {
  const current = currentAppVersion()
  if (!force && checkCache && Date.now() - checkCachedAt < CHECK_CACHE_MS) {
    return { ...checkCache, current }
  }
  const runtimeConfig = await readRuntimeConfig()
  const apiUrl = (process.env.GATEWAY_API_URL?.trim() || DEFAULT_GATEWAY_API_URL).replace(/\/+$/, '')
  const headers: Record<string, string> = {
    'User-Agent': 'lxgateway/1.0',
    Accept: 'application/vnd.github+json',
  }
  const githubToken = String(runtimeConfig.githubToken ?? '').trim()
  if (githubToken) headers.Authorization = `Bearer ${githubToken}`

  const fallback: LatestCheck = {
    version: null,
    tag: null,
    name: null,
    url: null,
    body: null,
    publishedAt: null,
    checkedAt: nowIso(),
    current,
    updateAvailable: false,
    error: null,
  }

  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(30000),
    })
    if (response.status === 403 && (!githubToken || response.headers.get('x-ratelimit-remaining') === '0')) {
      throw new Error('GitHub API 限流：请配置 GitHub Token')
    }
    let release: {
      tag_name?: unknown
      name?: unknown
      html_url?: unknown
      body?: unknown
      published_at?: unknown
    }
    if (response.status === 404) {
      // 没有正式 Release 时退回按 tags 取最高版本，便于只用 git tag 发版。
      const tagResponse = await fetch(`${apiUrl.replace(/\/$/, '')}/tags?per_page=100`, {
        headers,
        signal: AbortSignal.timeout(30000),
      })
      if (!tagResponse.ok) throw new Error(`GitHub API ${tagResponse.status}`)
      const tags = await tagResponse.json() as Array<{ name?: unknown }>
      const versions = tags
        .map(item => ({ name: String(item.name ?? ''), tag: semverTag(item.name) }))
        .filter(item => Boolean(item.tag))
        .sort((a, b) => (isNewerVersion(a.tag, b.tag) ? -1 : 1))
      if (!versions.length) throw new Error('仓库还没有可用的版本标签')
      release = { tag_name: versions[0].tag, name: versions[0].tag, html_url: null, body: null, published_at: null }
    } else {
      if (!response.ok) throw new Error(`GitHub API ${response.status}`)
      release = await response.json()
    }
    const tag = normalizeTag(release.tag_name)
    const version = tag
    checkCache = {
      version,
      tag,
      name: release.name ? String(release.name) : null,
      url: release.html_url ? String(release.html_url) : null,
      body: release.body ? String(release.body).slice(0, 4000) : null,
      publishedAt: release.published_at ? String(release.published_at) : null,
      checkedAt: nowIso(),
      current,
      updateAvailable: !isDevBuild(current) && isNewerVersion(version, current),
      error: null,
    }
    checkCachedAt = Date.now()
    await updateSelfUpdateState(draft => {
      draft.lastCheck = checkCache?.checkedAt ?? null
      draft.latest = checkCache ? toCachedRelease(checkCache) : null
    })
    return checkCache
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await updateSelfUpdateState(draft => {
      draft.lastCheck = nowIso()
      draft.lastError = message
    })
    return { ...fallback, error: message }
  }
}

async function inspectSelf(): Promise<DockerContainer | null> {
  if (!isDockerSocketAvailable()) return null
  return inspectSelfContainer()
}

function configFromContainer(container: DockerContainer): {
  env: string[]
  binds: string[]
  portBindings: Record<string, unknown>
  exposedPorts: Record<string, unknown>
  restartPolicy: { Name: string; MaximumRetryCount?: number }
  labels: Record<string, string>
  networkMode: string
  hostname: string
  extraHosts: string[]
} {
  const config = container.Config ?? {}
  const host = container.HostConfig ?? {}
  const networks = container.NetworkSettings?.Networks ?? {}
  const networkNames = Object.keys(networks)
  const network = networkNames.length ? networkNames[0] : String(host.NetworkMode ?? 'default')
  // 新镜像自带最新 APP_VERSION，不要把旧容器里的版本变量复制过去。
  const env = (Array.isArray(config.Env) ? config.Env.map(String) : [])
    .filter(line => !line.startsWith('APP_VERSION='))
  const binds: string[] = Array.isArray(host.Binds) ? host.Binds.map(String) : []
  // HostConfig.Binds 只包含 bind mount；命名卷在 Mounts 里，需要一起恢复。
  if (Array.isArray(container.Mounts)) {
    for (const mount of container.Mounts) {
      if (!mount || !mount.Destination) continue
      if (mount.Type === 'volume' && mount.Name) {
        binds.push(`${mount.Name}:${mount.Destination}`)
      } else if (mount.Type === 'bind' && mount.Source) {
        binds.push(`${mount.Source}:${mount.Destination}`)
      }
    }
  }
  const extraHosts = Array.isArray(host.ExtraHosts) ? host.ExtraHosts.map(String) : []
  const labels: Record<string, string> = {}
  if (config.Labels && typeof config.Labels === 'object') {
    for (const [key, value] of Object.entries(config.Labels as Record<string, unknown>)) {
      labels[key] = String(value ?? '')
    }
  }
  const restart = host.RestartPolicy && typeof host.RestartPolicy === 'object' ? host.RestartPolicy as { Name?: string; MaximumRetryCount?: number } : {}
  const idPrefix = String(container.Id ?? '').slice(0, 12)
  const hostname = String(config.Hostname ?? '')
  // Docker 默认把容器 ID 前 12 位作为 hostname，直接复制会让新容器无法再通过 hostname 识别自身。
  const customHostname = hostname && hostname !== idPrefix && hostname !== container.Id ? hostname : ''
  return {
    env,
    binds: dedupeBinds(binds),
    portBindings: (host.PortBindings as Record<string, unknown>) ?? {},
    exposedPorts: (config.ExposedPorts as Record<string, unknown>) ?? {},
    restartPolicy: {
      Name: String(restart.Name ?? 'no'),
      MaximumRetryCount: restart.MaximumRetryCount ?? 0,
    },
    labels,
    networkMode: network,
    hostname: customHostname,
    extraHosts,
  }
}

function withDockerSocketBind(binds: string[], container: DockerContainer): string[] {
  const socketPath = dockerSocketHostPath()
  const hasDestination = binds.some(bind => parseBind(bind)?.destination === socketPath)
  if (hasDestination) return binds
  const source = container.Mounts?.find(mount => mount.Destination === socketPath)?.Source
  return dedupeBinds([...binds, `${source || socketPath}:${socketPath}`])
}

export async function getSelfUpdateStatus(): Promise<SelfUpdateEngine> {
  const persisted = await readSelfUpdateState()
  const fileLogs = await readUpdateLogs(160)
  const current = currentAppVersion()
  const latest = checkCache
    ? latestFromCached(toCachedRelease(checkCache), current)
    : latestFromCached(persisted.latest, current)
  return {
    currentVersion: current,
    latest,
    running: Boolean(updatingPromise) || isPendingFresh(persisted.inProgress),
    pending: persisted.inProgress,
    dockerAvailable: isDockerSocketAvailable(),
    lastSuccess: persisted.lastSuccess,
    lastError: persisted.lastError,
    history: persisted.history,
    logs: progressLines.length ? progressLines : fileLogs,
  }
}

export const checkForUpdate = fetchLatestReleaseInfo

export async function performSelfUpdate(): Promise<{ ok: boolean; error?: string; started?: boolean }> {
  if (updatingPromise) return updatingPromise
  updatingPromise = (async () => {
    progressLines = []
    const fromVersion = currentAppVersion()
    appendProgress('info', `开始检查更新，当前版本 ${fromVersion}`)
    try {
      const persisted = await readSelfUpdateState()
      if (isPendingFresh(persisted.inProgress)) throw new Error('已有更新任务进行中，请稍后再试')

      const latest = await fetchLatestReleaseInfo(true)
      if (!latest.version) throw new Error('未获取到最新版本信息')
      if (!latest.updateAvailable) throw new Error(`已是最新版本（${fromVersion}）`)

      appendProgress('info', `最新版本 ${latest.version}，准备更新`)
      if (!isDockerSocketAvailable()) {
        throw new Error('未挂载 Docker socket，无法自动更新。请在 NAS 上给容器挂载 /var/run/docker.sock 后重试')
      }
      const currentContainer = await inspectSelf()
      if (!currentContainer?.Id) throw new Error('无法识别当前容器')

      const candidates = [
        formatImage(DEFAULT_IMAGE_REPOSITORY, latest.version),
        formatImage(GHCR_IMAGE_REPOSITORY, latest.version),
      ]
      let image = ''
      for (const candidate of candidates) {
        appendProgress('info', `尝试拉取镜像 ${candidate}`)
        try {
          await pullImage(candidate, detail => appendProgress('info', detail))
          image = candidate
          break
        } catch (error) {
          appendProgress('warn', `拉取 ${candidate} 失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (!image) throw new Error('所有镜像源拉取失败，请检查网络或降级重试')

      const target = currentContainer.Name.replace(/^\/+/, '')
      const cloned = configFromContainer(currentContainer)
      const updatePlan: UpdatePlan = {
        mode: 'update',
        target,
        oldContainerId: currentContainer.Id,
        oldName: `${target}-old-${Date.now()}`,
        image,
        fromVersion,
        toVersion: latest.version,
        createdAt: nowIso(),
        container: {
          env: cloned.env,
          binds: cloned.binds,
          portBindings: cloned.portBindings,
          exposedPorts: cloned.exposedPorts,
          restartPolicy: cloned.restartPolicy,
          labels: cloned.labels,
          networkMode: cloned.networkMode,
          hostname: cloned.hostname,
          extraHosts: cloned.extraHosts,
        },
      }

      const socketPath = dockerSocketHostPath()
      const helperBinds = withDockerSocketBind(cloned.binds, currentContainer)
      // 用新镜像启动一次性助手容器：由它停旧容器并创建新容器，避免当前进程自杀。
      appendProgress('info', '启动更新助手容器')
      const helper = await createContainer({
        name: `${target}-updater-${Date.now()}`,
        image,
        env: [
          `SELF_UPDATE_PLAN=${encodePlan(updatePlan)}`,
          `DATA_DIR=${config.dataDir}`,
          `DOCKER_HOST_SOCKET=${socketPath}`,
        ],
        binds: helperBinds,
        networkMode: 'none',
        restartPolicy: { Name: 'no' },
        autoRemove: true,
        cmd: ['node', '--import', 'tsx', 'src/self-update/helper.ts'],
        workingDir: '/app',
        labels: { 'lx.gateway.updater': '1' },
      })
      try {
        await updateSelfUpdateState((draft) => {
          draft.inProgress = {
            mode: 'update',
            startedAt: nowIso(),
            fromVersion,
            toVersion: latest.version,
          }
          draft.lastError = null
        })
        await startContainer(helper.id)
      } catch (error) {
        await removeContainer(helper.id, true).catch(() => {})
        await updateSelfUpdateState(draft => { draft.inProgress = null })
        throw error
      }
      appendProgress('info', '更新助手已启动，服务即将短暂中断，随后自动恢复')
      return { ok: true, started: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      appendProgress('error', message)
      await updateSelfUpdateState(draft => {
        draft.inProgress = null
        draft.lastError = message
        draft.history.push({
          time: nowIso(),
          fromVersion,
          toVersion: null,
          fromImage: null,
          toImage: null,
          ok: false,
          error: message,
          rolledBack: false,
        })
        draft.history = draft.history.slice(-20)
      })
      return { ok: false, error: message }
    } finally {
      updatingPromise = null
    }
  })()
  return updatingPromise
}

export async function getSelfUpdateProgress(): Promise<{ running: boolean; lines: Array<{ time: string; level: string; message: string }> }> {
  const persisted = await readSelfUpdateState()
  const lines = progressLines.length ? progressLines : await readUpdateLogs(160)
  return { running: Boolean(updatingPromise) || isPendingFresh(persisted.inProgress), lines }
}

export async function performRollback(): Promise<{ ok: boolean; error?: string }> {
  if (updatingPromise) return { ok: false, error: '更新进行中，请稍后再试' }
  try {
    if (!isDockerSocketAvailable()) throw new Error('未挂载 Docker socket，无法执行回滚')
    const currentContainer = await inspectSelf()
    if (!currentContainer?.Id) throw new Error('无法识别当前容器')
    const target = currentContainer.Name.replace(/^\/+/, '')
    const matchingOld = await listContainers(container => {
      const name = container.Name.replace(/^\/+/, '')
      return name.startsWith(`${target}-old-`)
    })
    let oldId = matchingOld.length ? matchingOld[0].Id : ''
    if (!oldId) {
      const fallback = await listContainers(container => String(container.Name).includes('-old-'))
      if (!fallback.length) return { ok: false, error: '未找到上一个版本的旧容器' }
      oldId = fallback[0].Id
    }
    const persisted = await readSelfUpdateState()
    if (isPendingFresh(persisted.inProgress)) return { ok: false, error: '更新任务进行中，请稍后再试' }
    const oldContainer = await inspectContainer(oldId).catch(() => null)
    const oldVersion = (Array.isArray(oldContainer?.Config?.Env) ? oldContainer.Config.Env.map(String) : [])
      .find(line => line.startsWith('APP_VERSION='))?.slice('APP_VERSION='.length) || ''
    if (oldId === currentContainer.Id) return { ok: false, error: '当前没有可回滚的旧版本容器' }

    const cloned = configFromContainer(currentContainer)
    const socketPath = dockerSocketHostPath()
    const helperBinds = withDockerSocketBind(cloned.binds, currentContainer)
    const rollbackPlan: UpdatePlan = {
      mode: 'rollback',
      target,
      oldContainerId: oldId,
      oldName: '',
      currentContainerId: currentContainer.Id,
      image: currentContainer.Image,
      fromVersion: currentAppVersion(),
      toVersion: oldVersion || '上一版本',
      createdAt: nowIso(),
    }
    appendProgress('info', `启动回滚助手，恢复旧容器 ${oldId}`)
    const helper = await createContainer({
      name: `${target}-rollbacker-${Date.now()}`,
      image: currentContainer.Image,
      env: [
        `SELF_UPDATE_PLAN=${encodePlan(rollbackPlan)}`,
        `DATA_DIR=${config.dataDir}`,
        `DOCKER_HOST_SOCKET=${socketPath}`,
      ],
      binds: helperBinds,
      networkMode: 'none',
      restartPolicy: { Name: 'no' },
      autoRemove: true,
      cmd: ['node', '--import', 'tsx', 'src/self-update/helper.ts'],
      workingDir: '/app',
      labels: { 'lx.gateway.updater': '1' },
    })
    await startContainer(helper.id)
    await updateSelfUpdateState((draft) => {
      draft.inProgress = {
        mode: 'rollback',
        startedAt: nowIso(),
        fromVersion: currentAppVersion(),
        toVersion: null,
      }
    })
    appendProgress('info', '回滚助手已启动，服务即将短暂中断')
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    appendProgress('error', message)
    return { ok: false, error: message }
  }
}
