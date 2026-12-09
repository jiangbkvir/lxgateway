<script setup lang="ts">
const gateway = useGateway()
const { formatTime } = useTime()
const rotating = ref(false)
const loading = ref(true)

onMounted(async () => {
  try {
    await gateway.refreshBase()
  } finally {
    loading.value = false
  }
})

const sourceAddress = computed(() => gateway.sourceUrl.value || '')

const runtime = computed(() => gateway.overview.value?.config ?? {})

const copyAddress = async () => {
  if (!sourceAddress.value) return
  try {
    await navigator.clipboard.writeText(sourceAddress.value)
    ElMessage.success('音源地址已复制')
  } catch {
    ElMessage.error('复制失败，请手动选择地址')
  }
}

const downloadSourceScript = async () => {
  if (!sourceAddress.value) return
  try {
    const response = await fetch('/api/admin/source-script')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const blob = await response.blob()
    const disposition = response.headers.get('Content-Disposition') ?? ''
    const matched = /filename="([^"]+)"/.exec(disposition)
    const fileName = matched?.[1] ?? `${sourceAddress.value.split('/').filter(Boolean).pop() ?? 'source'}.js`
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    ElMessage.success('音源 JS 已下载')
  } catch {
    ElMessage.error('下载失败，请刷新后重试')
  }
}

const rotate = async () => {
  try {
    await ElMessageBox.confirm(
      '更换后旧音源地址会立即失效，已导入的客户端需要重新导入新地址。',
      '更换音源路由',
      {
        type: 'warning',
        confirmButtonText: '确认更换',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  rotating.value = true
  try {
    const result = await apiFetch('/api/admin/source-route', {
      method: 'POST',
      body: { legacySourceRoute: false },
    })
    if (result.code === 0) {
      ElMessage.success('路由已更换，请重新导入客户端音源')
      await gateway.refreshBase()
    } else {
      ElMessage.error(result.message ?? '更换失败')
    }
  } finally {
    rotating.value = false
  }
}

const overview = computed(() => gateway.overview.value ?? {})
const cacheEntries = computed(() => overview.value.cache?.entries ?? 0)
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <el-card class="gateway-card hero-card" shadow="never">
      <div class="hero-copy">
        <el-tag type="success" effect="dark" round>运行中</el-tag>
        <h2>一个固定地址，持续使用最新音源</h2>
        <p>客户端只需导入一次下方随机地址，服务端自动同步 release、动态排名并执行故障切换。</p>
        <div class="hero-url">
          <code>{{ sourceAddress || '正在获取音源地址…' }}</code>
          <el-button
            size="small"
            type="primary"
            :disabled="!sourceAddress"
            @click="copyAddress"
          >
            复制
          </el-button>
          <el-button
            size="small"
            :disabled="!sourceAddress"
            @click="downloadSourceScript"
          >
            下载音源js
          </el-button>
          <el-button
            size="small"
            :loading="rotating"
            @click="rotate"
          >
            更换路由
          </el-button>
        </div>
      </div>
    </el-card>

    <el-row :gutter="16">
      <el-col :xs="12" :sm="12" :md="6">
        <el-card class="gateway-card stat-card" shadow="never">
          <span class="stat-label">当前版本</span>
          <strong class="stat-value">{{ overview.release?.tag ?? '未同步' }}</strong>
          <span class="stat-hint">最近一次 release</span>
        </el-card>
      </el-col>
      <el-col :xs="12" :sm="12" :md="6">
        <el-card class="gateway-card stat-card" shadow="never">
          <span class="stat-label">音源总数</span>
          <strong class="stat-value">{{ overview.sources ?? 0 }}</strong>
          <span class="stat-hint">启用 {{ overview.enabled ?? 0 }} 个</span>
        </el-card>
      </el-col>
      <el-col :xs="12" :sm="12" :md="6">
        <el-card class="gateway-card stat-card" shadow="never">
          <span class="stat-label">同步间隔</span>
          <strong class="stat-value">{{ runtime.syncIntervalHours ?? '-' }} 小时</strong>
          <span class="stat-hint">{{ runtime.syncOnStart ? '启动时自动检查' : '启动时跳过同步' }}</span>
          <div class="stat-times">
            <div>
              <span>上次同步</span>
              <b>{{ formatTime(overview.sync?.lastSync, false) }}</b>
            </div>
            <div>
              <span>下次预计</span>
              <b>{{ formatTime(overview.sync?.nextSync, false) }}</b>
            </div>
          </div>
        </el-card>
      </el-col>
      <el-col :xs="12" :sm="12" :md="6">
        <el-card class="gateway-card stat-card" shadow="never">
          <span class="stat-label">解析缓存</span>
          <strong class="stat-value">{{ cacheEntries }}</strong>
          <span class="stat-hint">TTL {{ runtime.cacheTtlSeconds ?? 0 }} 秒</span>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16">
      <el-col :xs="24" :md="12">
        <el-card class="gateway-card" shadow="never">
          <template #header>
            <div class="card-heading">
              <div>
                <h2>快速开始</h2>
                <p>导入一次即可，后续更新自动生效</p>
              </div>
            </div>
          </template>
          <ol class="gateway-steps">
            <li>复制上方随机音源地址，在 LX Music 中在线导入。</li>
            <li>在「音源管理」中启用各平台需要的音源。</li>
            <li>在「音源管理」中上传额外脚本，与自动导入音源一起参与动态排名。</li>
            <li>在「处理记录」中查看每次解析与故障切换详情。</li>
          </ol>
        </el-card>
      </el-col>
      <el-col :xs="24" :md="12">
        <el-card class="gateway-card" shadow="never">
          <template #header>
            <div class="card-heading">
              <div>
                <h2>运行状态</h2>
                <p>调度、缓存与故障切换参数</p>
              </div>
            </div>
          </template>
          <div class="status-list">
            <div class="status-row">
              <span>同步状态</span>
              <el-tag :type="(overview.sync?.syncing ?? overview.sync?.running) ? 'warning' : 'success'" size="small">
                {{ (overview.sync?.syncing ?? overview.sync?.running) ? '同步中' : '空闲' }}
              </el-tag>
            </div>
            <div class="status-row">
              <span>上次检查</span>
              <b class="small-text">{{ formatTime(overview.sync?.lastCheck, false) }}</b>
            </div>
            <div class="status-row">
              <span>请求超时</span>
              <b>{{ runtime.requestTimeoutMs ?? '-' }} ms</b>
            </div>
            <div class="status-row">
              <span>故障冷却</span>
              <b>{{ runtime.cooldownSeconds ?? '-' }} 秒</b>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>
