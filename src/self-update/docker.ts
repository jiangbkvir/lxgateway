import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import type { IncomingMessage } from 'node:http'

export interface DockerContainer {
  Id: string
  Name: string
  Names?: string[]
  Image: string
  State?: {
    Running?: boolean
    Status?: string
    RestartCount?: number
  }
  Config?: Record<string, unknown>
  HostConfig?: Record<string, unknown>
  Mounts?: Array<{ Type?: string; Name?: string; Source?: string; Destination?: string }>
  NetworkSettings?: {
    Networks?: Record<string, unknown>
  }
}

export interface ContainerConfig {
  name: string
  image: string
  env?: string[]
  binds?: string[]
  portBindings?: Record<string, unknown>
  restartPolicy?: { Name: string; MaximumRetryCount?: number }
  labels?: Record<string, string>
  networkMode?: string
  hostname?: string
  extraHosts?: string[]
  cmd?: string[]
  entrypoint?: string[]
  workingDir?: string
  user?: string
  exposedPorts?: Record<string, unknown>
  autoRemove?: boolean
}

const SOCKET_CANDIDATES = [
  '/var/run/docker.sock',
  '/run/docker.sock',
]

function socketPath(): string | null {
  const configured = String(process.env.DOCKER_HOST_SOCKET ?? '').trim()
  if (configured) return configured
  for (const candidate of SOCKET_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {}
  }
  return null
}

export function dockerSocketHostPath(): string {
  return socketPath() ?? '/var/run/docker.sock'
}

export function isDockerSocketAvailable(): boolean {
  return socketPath() !== null
}

export function decodeChunkedBody(buffer: Buffer): Buffer {
  let offset = 0
  const chunks: Buffer[] = []
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd < 0) break
    const size = Number.parseInt(buffer.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim(), 16)
    if (!Number.isFinite(size) || size < 0) break
    offset = lineEnd + 2
    if (size === 0) break
    if (offset + size > buffer.length) break
    chunks.push(buffer.subarray(offset, offset + size))
    offset += size
    if (buffer.subarray(offset, offset + 2).toString('ascii') === '\r\n') offset += 2
  }
  return Buffer.concat(chunks)
}

function requestSocket(sock: string, method: string, pathname: string, body?: string): Promise<{ status: number; headers: Record<string, string>; text: () => Promise<string> }> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(sock)
    const chunks: Buffer[] = []
    let settled = false
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      client.destroy()
      reject(new Error('Docker socket 请求超时'))
    }, 60000)

    client.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(error)
    })
    client.once('connect', () => {
      const headers = [
        `${method} ${pathname} HTTP/1.1`,
        'Host: docker',
        'Connection: close',
      ]
      if (body !== undefined) {
        headers.push(`Content-Length: ${Buffer.byteLength(body)}`)
        headers.push('Content-Type: application/json')
      }
      client.write(headers.join('\r\n') + '\r\n\r\n' + (body ?? ''))
    })
    client.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk))
    })
    client.on('end', () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      const buffer = Buffer.concat(chunks)
      const separator = buffer.indexOf('\r\n\r\n')
      if (separator < 0) {
        reject(new Error('Docker socket 响应格式错误'))
        return
      }
      const headerText = buffer.subarray(0, separator).toString('utf8')
      let bodyBuffer: Buffer = buffer.subarray(separator + 4)
      const statusLine = headerText.split('\r\n')[0] ?? ''
      const status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(statusLine)?.[1] ?? 0)
      const headersMap: Record<string, string> = {}
      for (const line of headerText.split('\r\n').slice(1)) {
        const index = line.indexOf(':')
        if (index < 0) continue
        headersMap[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
      }
      if ((headersMap['transfer-encoding'] ?? '').toLowerCase().includes('chunked')) {
        bodyBuffer = decodeChunkedBody(bodyBuffer)
      }
      resolve({
        status,
        headers: headersMap,
        text: async () => bodyBuffer.toString('utf8'),
      })
    })
  })
}

async function requestSock<T>(method: string, pathname: string, body?: unknown): Promise<T> {
  const sock = socketPath()
  if (!sock) throw new Error('未挂载 Docker socket，无法执行容器操作')
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const response = await requestSocket(sock, method, pathname, payload)
  if (response.status >= 400) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Docker API ${response.status}: ${detail.slice(0, 300)}`)
  }
  const text = await response.text()
  if (!text.trim()) return undefined as T
  return JSON.parse(text) as T
}

export async function inspectSelfContainer(): Promise<DockerContainer | null> {
  const sock = socketPath()
  if (!sock) return null
  try {
    return await requestSock<DockerContainer>('GET', `/containers/${encodeURIComponent('self')}/json`)
  } catch {
    // 老版本 Docker 不支持 self 别名时，退回用容器内 hostname（通常为短容器 ID）。
    try {
      const hostname = os.hostname()
      if (hostname) {
        try {
          return await requestSock<DockerContainer>('GET', `/containers/${encodeURIComponent(hostname)}/json`)
        } catch {
          const containers = await listContainers(() => true)
          const self = containers.find(container =>
            container.Id.startsWith(hostname)
            || container.Name.replace(/^\/+/, '') === hostname
            || String((container.Config as Record<string, unknown> | undefined)?.Hostname ?? '') === hostname,
          )
          if (self) return inspectContainer(self.Id)
        }
      }
    } catch {}
    return null
  }
}

export async function inspectContainer(id: string): Promise<DockerContainer> {
  return requestSock<DockerContainer>('GET', `/containers/${encodeURIComponent(id)}/json`)
}

export async function pullImage(image: string, onProgress?: (detail: string) => void): Promise<void> {
  const sock = socketPath()
  if (!sock) throw new Error('未挂载 Docker socket，无法拉取镜像')
  await new Promise<void>((resolve, reject) => {
    const client = net.createConnection(sock)
    const chunks: Buffer[] = []
    let settled = false
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      client.destroy()
      reject(new Error('Docker pull 超时'))
    }, 600000)

    client.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(error)
    })
    client.once('connect', () => {
      const slash = image.lastIndexOf('/')
      const colon = image.lastIndexOf(':')
      const hasTag = colon > slash
      const repo = hasTag ? image.slice(0, colon) : image
      const tag = hasTag ? image.slice(colon + 1) : 'latest'
      client.write(`POST /images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)} HTTP/1.1\r\nHost: docker\r\nConnection: close\r\n\r\n`)
    })
    let lastHeartbeat = Date.now()
    client.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk))
      if (!settled && Date.now() - lastHeartbeat > 8000) {
        lastHeartbeat = Date.now()
        onProgress?.('正在拉取镜像…')
      }
    })
    client.on('end', () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      const raw = Buffer.concat(chunks)
      const separator = raw.indexOf('\r\n\r\n')
      if (separator < 0) {
        reject(new Error('Docker pull 失败：响应格式错误'))
        return
      }
      const headerText = raw.subarray(0, separator).toString('utf8')
      const status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(headerText.split('\r\n')[0] ?? '')?.[1] ?? 0)
      let body: Buffer = raw.subarray(separator + 4)
      if (/transfer-encoding:\s*chunked/i.test(headerText)) body = decodeChunkedBody(body)
      const text = body.toString('utf8')
      const events: Array<{ status?: string; error?: string; errorDetail?: { message?: string } }> = []
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) continue
        try { events.push(JSON.parse(trimmed)) } catch {}
      }
      const failure = events.map(event => event.errorDetail?.message || event.error).find(Boolean)
      if (status !== 200) {
        reject(new Error(`Docker pull 失败：HTTP ${status}\n${failure || text.slice(-300)}`))
        return
      }
      if (failure) {
        reject(new Error(`Docker pull 失败：${failure}`))
        return
      }
      const finalStatus = events.map(event => event.status).filter(Boolean).pop()
      if (finalStatus) onProgress?.(finalStatus)
      resolve()
    })
  })
}

export async function createContainer(config: ContainerConfig): Promise<{ id: string }> {
  const query = config.name ? `?name=${encodeURIComponent(config.name)}` : ''
  const response = await requestSock<{ Id?: string; id?: string }>('POST', `/containers/create${query}`, {
    Image: config.image,
    Env: config.env ?? [],
    Cmd: config.cmd ?? null,
    Entrypoint: config.entrypoint ?? null,
    WorkingDir: config.workingDir ?? '',
    User: config.user ?? '',
    ExposedPorts: config.exposedPorts ?? null,
    HostConfig: {
      Binds: config.binds ?? null,
      PortBindings: config.portBindings ?? null,
      RestartPolicy: config.restartPolicy ?? null,
      ExtraHosts: config.extraHosts ?? null,
      NetworkMode: config.networkMode ?? null,
      AutoRemove: config.autoRemove ?? false,
    },
    Labels: config.labels ?? null,
    Hostname: config.hostname ?? null,
  })
  const id = String(response?.Id ?? response?.id ?? '')
  if (!id) throw new Error('Docker 未返回新容器 ID')
  return { id }
}

export async function startContainer(id: string): Promise<void> {
  await requestSock('POST', `/containers/${encodeURIComponent(id)}/start`)
}

export async function stopContainer(id: string, timeout = 10): Promise<void> {
  await requestSock('POST', `/containers/${encodeURIComponent(id)}/stop?t=${timeout}`)
}

export async function renameContainer(id: string, name: string): Promise<void> {
  await requestSock('POST', `/containers/${encodeURIComponent(id)}/rename?name=${encodeURIComponent(name)}`)
}

export async function removeContainer(id: string, force = true): Promise<void> {
  await requestSock('DELETE', `/containers/${encodeURIComponent(id)}?force=${force ? 1 : 0}`)
}

export async function inspectImage(image: string): Promise<unknown> {
  return requestSock('GET', `/images/${encodeURIComponent(image)}/json`).catch(() => null)
}

export async function listContainers(filter: (container: DockerContainer) => boolean): Promise<DockerContainer[]> {
  const containers = await requestSock<DockerContainer[]>('GET', '/containers/json?all=1')
  return containers
    .map(container => ({ ...container, Name: container.Names?.[0] ?? container.Name }))
    .filter(filter)
}

export type { IncomingMessage }
