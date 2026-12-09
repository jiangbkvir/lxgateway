<script setup lang="ts">
import type { RuntimeConfigPayload } from '../types'

const gateway = useGateway()
const saving = ref(false)
const proxyPresets = ref<string[]>([])
const defaults = ref<Partial<RuntimeConfigPayload>>({})
const form = reactive({
  syncIntervalHours: 6,
  syncOnStart: true,
  sourceOrigin: '',
  obfuscateSource: false,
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
  healthScoreHalfLifeHours: 72,
  maxRecordAgeDays: 30,
  maxRecordRows: 50000,
  githubApiUrl: 'https://api.github.com/repos/guoyue2010/lxmusic-',
  githubToken: '',
  downloadProxyTemplate: '',
})

const load = async () => {
  const result = await apiFetch('/api/admin/runtime')
  if (result.code === 0) {
    Object.assign(form, result.config)
    if (!form.sourceOrigin && typeof window !== 'undefined') {
      form.sourceOrigin = new URL(window.location.href).origin
    } else if (!form.sourceOrigin && gateway.sourceUrl.value) {
      try {
        form.sourceOrigin = new URL(gateway.sourceUrl.value).origin
      } catch {
        form.sourceOrigin = ''
      }
    }
    // Auto-detect and persist sourceOrigin if still empty
    if (!form.sourceOrigin && typeof window !== 'undefined') {
      const detectedOrigin = new URL(window.location.href).origin
      form.sourceOrigin = detectedOrigin
      // Persist to database via API
      await apiFetch('/api/admin/runtime', {
        method: 'PUT',
        body: { sourceOrigin: detectedOrigin }
      })
      .then(res => {
        if (res.code === 0) {
          ElMessage.success('检测到访问地址并已保存到数据库')
        }
      })
      .catch(() => {})
    }
    proxyPresets.value = Array.isArray(result.downloadProxyPresets) ? result.downloadProxyPresets : []
    defaults.value = (result.defaults ?? {}) as Partial<RuntimeConfigPayload>
  }
}

const useCurrentOrigin = () => {
  if (typeof window === 'undefined') return
  form.sourceOrigin = new URL(window.location.href).origin
}

onMounted(load)

const save = async () => {
  saving.value = true
  try {
    const result = await apiFetch('/api/admin/runtime', {
      method: 'PUT',
      body: { ...form },
    })
    if (result.code === 0) {
      ElMessage.success('配置已保存')
      await gateway.refreshBase()
      form.sourceOrigin = gateway.sourceOrigin.value
    } else {
      ElMessage.error(result.message ?? '保存失败')
    }
  } finally {
    saving.value = false
  }
}

const proxyLines = computed(() =>
  String(form.downloadProxyTemplate ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean),
)

const fillProxyPresets = () => {
  if (!proxyPresets.value.length) return
  const existing = new Set(proxyLines.value)
  const additions = proxyPresets.value.filter(item => !existing.has(item))
  form.downloadProxyTemplate = [...proxyLines.value, ...additions].join('\n')
  ElMessage.success(additions.length ? `已追加 ${additions.length} 个常用代理` : '常用代理已全部存在')
}

const resetDefaults = () => {
  if (!Object.keys(defaults.value).length) return
  Object.assign(form, defaults.value)
  ElMessage.info('已填入数据库默认值，点击「保存」后生效')
}

const CONFIG_HELP = {
  syncIntervalHours: '每隔多少小时检查一次上游最新 release；只有版本变化才会重新下载和解压。',
  syncOnStart: '服务启动后立即检查一次上游版本；关闭则等到下一个定时周期。',
  cacheTtlSeconds: '同一平台、歌曲和音质的成功结果在此时长内优先复用，减少重复请求；0 表示关闭缓存。',
  maxRecordAgeDays: '处理记录和更新记录超过该天数后自动清理，避免 SQLite 持续膨胀。',
  maxRecordRows: '处理记录最多保留多少条；超过后自动删除最旧记录，0 表示仅按天数清理。',
  verifyPlayback: '已强制开启：返回地址前会读取真实音频字节，过滤网页/JSON 伪装的 audio/*、空响应、403/404 等“假成功”；历史配置开关仅保留兼容。',
  verifyTimeoutMs: '单个播放地址探测的最长等待时间，超时视为该候选失败并继续尝试下一个音源。',
  cacheRevalidate: '缓存地址返回前会再次轻量探测；地址失效时删除缓存并自动重新选择音源。',
  sourceOrigin: '客户端实际访问网关的协议、域名和端口，例如 https://example.com:8888。留空时自动从当前请求推断；设置后生成音源脚本和解析地址都使用这里的值，不包含随机路由。',
  obfuscateSource: '开启后音源 JS 主体会被混淆，LX 元数据注释仍保持明文；关闭后直接输出明文脚本，方便检查请求地址。',
  mediaProxy: '客户端播放网关短链，由服务端带 Range 和平台 Referer 转发；可解决防盗链、IP 绑定和地址过期。关闭后返回上游直链。',
  autoRank: '服务端按音质匹配、成功率、最近成功时间和平均耗时实时决定尝试顺序。',
  maxParallelCandidates: '首个候选失败后最多同时启动多少个候选救场；数值越大恢复越快，但上游压力也越大，1 表示串行。',
  hedgeDelayMs: '并发救场时相邻候选的启动间隔，避免同时打满上游；0 表示同时发起。',
  healthScoreHalfLifeHours: '健康评分的半衰期；越小越偏向最近表现，越大越重视长期稳定。',
  cooldownSeconds: '音源连续失败达到阈值后暂停参与排序的时长；冷却结束后自动恢复试用。',
  failureThreshold: '连续失败多少次后进入冷却；期间任意一次成功会清零连续失败计数。',
  requestTimeoutMs: '单个音源脚本执行一次请求的最长等待时间，超时后切换到下一个候选。',
  resolveBudgetMs: '一次客户端解析的总时长上限；超过后不再启动新候选，尽快返回已有结果或失败。',
  githubApiUrl: '网关从这里查询 guoyue2010/lxmusic- 的最新 release，决定下载哪个版本；已固定以避免误配置。',
  githubToken: 'GitHub 个人访问令牌（PAT），用于提升 release API 配额；需具备 public_repo 或 repo 权限。保存后同步立即使用，已配置时接口只返回掩码，不会回显明文。',
  downloadProxyTemplate: '一行一个 GitHub 下载代理，支持 {url} 占位符；下载按“直连 → 第 1 行 → 第 2 行 …”轮询，单个代理 15 秒无响应即跳过。',
}

</script>

<template>
  <div class="page-stack">
    <el-card class="gateway-card" shadow="never">
      <template #header>
        <div class="card-heading">
          <div>
            <h2>运行配置</h2>
            <p>以下值保存在 SQLite，服务启动和运行时优先读取数据库</p>
          </div>
          <div class="header-actions">
            <el-button @click="resetDefaults">恢复默认</el-button>
            <el-button type="primary" :loading="saving" @click="save">保存</el-button>
          </div>
        </div>
      </template>

      <el-form label-position="top">
        <el-row :gutter="16">
          <el-col :xs="24">
            <el-form-item label="访问来源地址">
              <el-input v-model="form.sourceOrigin" placeholder="留空自动识别，例如：https://example.com:8888" />
              <div class="source-origin-actions">
                <el-button size="small" @click="useCurrentOrigin">使用当前地址</el-button>
                <el-button size="small" @click="form.sourceOrigin = gateway.sourceOrigin.value">使用数据库值</el-button>
              </div>
              <div class="form-hint">{{ CONFIG_HELP.sourceOrigin }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="系统完全自动排序：优先最近成功、成功率高、响应快的音源；请求音质不可用时自动选择最接近且可播放的音质。"
          class="config-alert"
        />

        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <el-form-item label="音源脚本加密（混淆）">
              <el-switch v-model="form.obfuscateSource" />
              <div class="form-hint">{{ CONFIG_HELP.obfuscateSource }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="6">
            <el-form-item label="定时同步间隔（小时）">
              <el-input-number v-model="form.syncIntervalHours" :min="1" :max="168" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.syncIntervalHours }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="启动同步">
              <el-switch v-model="form.syncOnStart" />
              <div class="form-hint">{{ CONFIG_HELP.syncOnStart }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="解析缓存 TTL（秒）">
              <el-input-number v-model="form.cacheTtlSeconds" :min="0" :max="3600" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.cacheTtlSeconds }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="处理记录保留天数">
              <el-input-number v-model="form.maxRecordAgeDays" :min="1" :max="3650" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.maxRecordAgeDays }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="处理记录最大条数">
              <el-input-number v-model="form.maxRecordRows" :min="100" :max="2000000" :step="1000" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.maxRecordRows }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="8">
            <el-form-item label="校验播放地址">
              <el-switch v-model="form.verifyPlayback" disabled />
              <div class="form-hint">{{ CONFIG_HELP.verifyPlayback }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="8">
            <el-form-item label="播放校验超时（毫秒）">
              <el-input-number v-model="form.verifyTimeoutMs" :min="500" :max="20000" :step="500" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.verifyTimeoutMs }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="8">
            <el-form-item label="缓存命中校验">
              <el-tag type="info" effect="plain">自动执行</el-tag>
              <div class="form-hint">{{ CONFIG_HELP.cacheRevalidate }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="8">
            <el-form-item label="媒体代理">
              <el-switch v-model="form.mediaProxy" />
              <div class="form-hint">{{ CONFIG_HELP.mediaProxy }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="8">
            <el-form-item label="自动排序">
              <el-tag type="success" effect="plain">自动排序（固定）</el-tag>
              <div class="form-hint">{{ CONFIG_HELP.autoRank }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="8">
            <el-form-item label="并发竞争候选数">
              <el-input-number v-model="form.maxParallelCandidates" :min="1" :max="8" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.maxParallelCandidates }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="8">
            <el-form-item label="后续候选延迟（毫秒）">
              <el-input-number v-model="form.hedgeDelayMs" :min="0" :max="10000" :step="50" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.hedgeDelayMs }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="24">
            <el-form-item label="健康评分半衰期（小时）">
              <el-input-number v-model="form.healthScoreHalfLifeHours" :min="1" :max="720" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.healthScoreHalfLifeHours }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24" :sm="6">
            <el-form-item label="故障冷却（秒）">
              <el-input-number v-model="form.cooldownSeconds" :min="0" :max="86400" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.cooldownSeconds }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="故障阈值">
              <el-input-number v-model="form.failureThreshold" :min="1" :max="20" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.failureThreshold }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="音源请求超时（毫秒）">
              <el-input-number v-model="form.requestTimeoutMs" :min="1000" :max="120000" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.requestTimeoutMs }}</div>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="6">
            <el-form-item label="单次解析总预算（毫秒）">
              <el-input-number v-model="form.resolveBudgetMs" :min="3000" :max="120000" :step="1000" style="width: 100%" />
              <div class="form-hint">{{ CONFIG_HELP.resolveBudgetMs }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24">
            <el-form-item label="GitHub 仓库 API 地址">
              <el-input v-model="form.githubApiUrl" readonly>
                <template #prefix>
                  <el-tag size="small" type="info" effect="plain">固定</el-tag>
                </template>
              </el-input>
              <div class="form-hint">{{ CONFIG_HELP.githubApiUrl }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24">
            <el-form-item label="GitHub Token">
              <el-input
                v-model="form.githubToken"
                type="password"
                show-password
                autocomplete="off"
                placeholder="ghp_... 或 github_pat_...；留空表示清除 Token"
              />
              <div class="form-hint">{{ CONFIG_HELP.githubToken }}</div>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="16">
          <el-col :xs="24">
            <el-form-item label="下载代理模板">
              <el-input
                v-model="form.downloadProxyTemplate"
                type="textarea"
                :rows="6"
                placeholder="一行一个代理，例如：&#10;https://gh-proxy.com/{url}&#10;https://ghproxy.net/{url}"
              />
              <div class="form-hint">{{ CONFIG_HELP.downloadProxyTemplate }}</div>
              <div class="proxy-actions">
                <el-button size="small" @click="fillProxyPresets">追加常用代理</el-button>
                <span class="proxy-count">当前已配置 {{ proxyLines.length }} 个代理</span>
              </div>
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.config-alert {
  margin-bottom: 18px;
}
.header-actions {
  display: flex;
  gap: 10px;
}
.form-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.form-hint code {
  color: var(--el-color-primary);
}
.proxy-count {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.proxy-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}
.source-origin-actions {
  display: flex;
  gap: 10px;
  margin-top: 8px;
}
</style>
