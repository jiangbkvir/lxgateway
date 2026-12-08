<script setup lang="ts">
import type { AttemptRecord } from '../types'

const gateway = useGateway()
const { formatTime } = useTime()
const { platformLabel, platforms } = usePlatform()
const platform = ref('')
const result = ref('')
const keyword = ref('')
const busy = ref(false)
const loading = ref(true)


onMounted(async () => {
  try {
    await reload()
  } finally {
    loading.value = false
  }
})

async function reload() {
  loading.value = true
  try {
    await gateway.refreshRecords({
      platform: platform.value,
      result: result.value,
      keyword: keyword.value,
    })
  } finally {
    loading.value = false
  }
}

const clear = async () => {
  try {
    await ElMessageBox.confirm(
      '确认清空全部处理记录？该操作不可恢复。',
      '清空记录',
      {
        type: 'warning',
        confirmButtonText: '清空',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  busy.value = true
  try {
    await apiFetch('/api/admin/records', { method: 'DELETE' })
    ElMessage.success('记录已清空')
    await reload()
  } finally {
    busy.value = false
  }
}

const prune = async () => {
  busy.value = true
  try {
    await apiFetch('/api/admin/records/prune', { method: 'POST' })
    ElMessage.success('过期记录已清理')
    await reload()
  } finally {
    busy.value = false
  }
}

const records = computed(() => gateway.records.value ?? [])

const attemptText = (attempt: AttemptRecord): string => {
  const source = String(attempt.sourceKey ?? '').split('/').pop() || '未知音源'
  const quality = attempt.quality ? ` · ${attempt.quality}` : ''
  const duration = attempt.durationMs != null ? ` · ${attempt.durationMs}ms` : ''
  if (attempt.result === 'success') return `${source} · 成功${quality}${duration}`
  if (attempt.result === 'cache') return `${source} · 缓存${quality}${duration}`
  if (attempt.result === 'coalesced') return `${source} · 合并等待结果${duration}`
  if (attempt.result === 'stale') return `${source} · 缓存失效${duration}`
  if (attempt.result === 'cooldown') return `${source} · 冷却跳过`
  return `${source} · ${attempt.error ?? '失败'}${duration}`
}

const attemptTitle = (attempt: AttemptRecord): string => [
  attempt.sourceKey || '未知音源',
  attempt.result,
  attempt.quality ? `音质 ${attempt.quality}` : '',
  attempt.error || '',
  attempt.durationMs != null ? `${attempt.durationMs}ms` : '',
].filter(Boolean).join(' · ')

const shortKey = (key: unknown): string => String(key ?? '').split('/').pop() || '—'
</script>

<template>
  <div class="page-stack">
    <el-card class="gateway-card" shadow="never">
      <template #header>
        <div class="card-heading">
          <div>
            <h2>处理记录</h2>
            <p>记录候选尝试、失败原因、最终成功源与耗时</p>
          </div>
          <div class="toolbar-row">
            <el-button :disabled="busy" @click="prune">清理过期</el-button>
            <el-button type="danger" plain :disabled="busy" @click="clear">
              清空
            </el-button>
          </div>
        </div>
      </template>

      <div class="filter-grid">
        <el-select v-model="platform" placeholder="全部平台" @change="reload">
          <el-option label="全部平台" value="" />
          <el-option v-for="item in platforms" :key="item" :label="platformLabel(item)" :value="item" />
        </el-select>
        <el-select v-model="result" placeholder="全部结果" @change="reload">
          <el-option label="全部结果" value="" />
          <el-option label="成功" value="success" />
          <el-option label="失败" value="failed" />
        </el-select>
        <el-input
          v-model="keyword"
          clearable
          placeholder="歌曲、来源、错误关键词"
          @keyup.enter="reload"
        />
        <el-button type="primary" @click="reload">查询</el-button>
      </div>

      <el-table v-loading="loading" :data="records" row-key="id" stripe>
        <el-table-column label="时间" width="185">
          <template #default="{ row }">
            <span class="small-text muted">{{ formatTime(row.time) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="平台" width="90">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ platformLabel(row.source) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="歌曲" min-width="190">
          <template #default="{ row }">
            <div class="source-cell">
              <strong>{{ row.name || row.song || '未命名' }}</strong>
              <span>{{ row.song || row.id }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="尝试链" min-width="300">
          <template #default="{ row }">
            <div class="attempt-list">
              <el-tooltip
                v-for="(attempt, index) in row.attempts ?? []"
                :key="index"
                :content="attemptTitle(attempt)"
                placement="top"
              >
                <el-tag
                  size="small"
                  :type="attempt.result === 'success' ? 'success'
                    : attempt.result === 'cache' || attempt.result === 'coalesced' ? 'info'
                    : attempt.result === 'cooldown' || attempt.result === 'stale' ? 'warning' : 'danger'"
                  effect="plain"
                >
                  {{ attemptText(attempt) }}
                </el-tag>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="结果" width="190">
          <template #default="{ row }">
            <el-tag :type="row.success ? 'success' : 'danger'" size="small">
              {{ row.success ? '成功' : '失败' }}
            </el-tag>
            <el-tooltip :content="row.sourceKey || '—'" placement="top">
              <div class="small-text muted">{{ shortKey(row.sourceKey) }}</div>
            </el-tooltip>
            <div v-if="row.success" class="small-text muted">
              {{ row.urlHost || '—' }}
              <template v-if="row.contentType"> · {{ row.contentType }}</template>
              <template v-if="row.cached"> · 缓存</template>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="耗时" width="90">
          <template #default="{ row }">
            <span class="small-text">{{ row.durationMs }} ms</span>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="暂无记录" />
        </template>
      </el-table>
    </el-card>
  </div>
</template>

<style scoped>
.attempt-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
