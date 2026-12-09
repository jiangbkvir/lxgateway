import { ElMessage, ElMessageBox } from 'element-plus'
import type { Ref } from 'vue'
import type { RuntimeConfigPayload, SourceItem } from '../types'

interface ApiResult {
  code: number
  message?: string
  csrf?: string
  username?: string
  source?: SourceItem
  url?: string
  config?: Partial<RuntimeConfigPayload>
  downloadProxyPresets?: string[]
  result?: { status?: string; message?: string }
  route?: string
  [key: string]: unknown
}

interface ApiOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
}

const csrf: Ref<string> = ref('')
const username: Ref<string> = ref('lxgateway')

export const useAuth = () => {
  const login = async (name: string, password: string): Promise<ApiResult> => {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: name, password }),
    })
    const data = await response.json().catch(() => ({ code: 1, message: '登录请求失败' })) as ApiResult
    if (data.code === 0) {
      csrf.value = data.csrf ?? ''
      username.value = name
    }
    return data
  }

  const initialize = async () => {
    if (csrf.value) return
    try {
      const response = await fetch('/api/admin/session')
      const data = await response.json()
      if (data.code === 0) {
        csrf.value = data.csrf ?? ''
        username.value = data.username ?? 'lxgateway'
      }
    } catch {}
  }

  const logout = async () => {
    await apiFetch('/api/admin/logout', { method: 'POST' })
    csrf.value = ''
    await navigateTo('/login')
  }

  const changePassword = async () => {
    let password
    try {
      const result = await ElMessageBox.prompt('请输入新密码（至少 8 位）', '修改密码', {
        confirmButtonText: '确认修改',
        cancelButtonText: '取消',
        inputType: 'password',
        inputPlaceholder: '至少 8 位',
        inputValidator: value => (String(value ?? '').length >= 8 ? true : '密码至少 8 位'),
      })
      password = result.value
    } catch {
      return
    }
    const data = await apiFetch('/api/admin/password', {
      method: 'POST',
      body: { password },
    })
    if (data.code === 0) ElMessage.success('密码已修改')
    else ElMessage.error(data.message ?? '密码修改失败')
  }

  return {
    csrf,
    username,
    loggedIn: computed(() => Boolean(csrf.value)),
    login,
    initialize,
    logout,
    changePassword,
  }
}

export const apiFetch = async (url: string, options: ApiOptions = {}): Promise<ApiResult> => {
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      'X-CSRF-Token': csrf.value,
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await response.json().catch(() => ({ code: 1, message: 'HTTP ' + response.status })) as ApiResult
  if (response.status === 401) {
    csrf.value = ''
    await navigateTo('/login')
  }
  if (response.status === 403) data.message = data.message ?? 'CSRF 校验失败'
  return data
}
