<script setup lang="ts">
const gateway = useGateway()
const { formatTime } = useTime()
const syncing = ref(false)
const loading = ref(true)

onMounted(async () => {
  try {
    await gateway.refreshBase()
  } finally {
    loading.value = false
  }
})

const syncNow = async () => {
  syncing.value = true
  try {
    const result = await apiFetch('/api/admin/sync', { method: 'POST' })
    if (result.code === 0) {
      ElMessage.success(
        result.result?.status === 'skipped' ? '当前已是最新版本' : '同步完成',
      )
      await gateway.refreshBase()
    } else {
      ElMessage.error(result.message ?? '同步失败')
    }
  } finally {
    syncing.value = false
  }
}

const logs = computed(() => gateway.updates.value ?? [])

const STATUS_TEXT: Record<string, string> = {
  success: '成功',
  failed: '失败',
  skipped: '已是最新',
  pending: '进行中',
}

const statusType = (status: string | undefined): 'success' | 'danger' | 'info' => {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  return 'info'
}

const statusText = (status: string | undefined): string => STATUS_TEXT[status ?? ''] ?? status ?? '—'
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <el-card class="gateway-card" shadow="never">
      <template #header>
        <div class="card-heading">
          <div>
            <h2>Release 同步</h2>
            <p>上游仓库：{{ gateway.overview.value?.config?.githubApiUrl ?? 'https://api.github.com/repos/guoyue2010/lxmusic-' }}</p>
          </div>
          <el-button type="primary" :loading="syncing" @click="syncNow">
            立即同步
          </el-button>
        </div>
      </template>

      <el-row :gutter="14">
        <el-col :xs="24" :sm="8">
          <el-card class="gateway-card stat-card" shadow="never">
            <span class="stat-label">当前版本</span>
            <strong class="stat-value">{{ gateway.overview.value?.release?.tag ?? '-' }}</strong>
            <span class="stat-hint">当前生效快照</span>
          </el-card>
        </el-col>
        <el-col :xs="24" :sm="8">
          <el-card class="gateway-card stat-card" shadow="never">
            <span class="stat-label">最后检查</span>
            <strong class="stat-value small-text">
              {{ formatTime(gateway.overview.value?.sync?.lastCheck) }}
            </strong>
            <span class="stat-hint">
              最近成功同步：{{ formatTime(gateway.overview.value?.sync?.lastSuccessSync) }}
            </span>
          </el-card>
        </el-col>
        <el-col :xs="24" :sm="8">
          <el-card class="gateway-card stat-card" shadow="never">
            <span class="stat-label">下次检查</span>
            <strong class="stat-value small-text">
              {{ formatTime(gateway.overview.value?.sync?.nextSync) }}
            </strong>
            <span class="stat-hint">
              每 {{ gateway.overview.value?.config?.syncIntervalHours ?? '-' }} 小时
            </span>
          </el-card>
        </el-col>
      </el-row>
    </el-card>

    <el-card class="gateway-card" shadow="never">
      <template #header>
        <div class="card-heading">
          <div>
            <h2>同步日志</h2>
            <p>记录新增、移除、保留与失败原因</p>
          </div>
          <el-tag effect="plain">{{ logs.length }} 条</el-tag>
        </div>
      </template>

      <el-table :data="logs" stripe>
        <el-table-column label="时间" width="190">
          <template #default="{ row }">
            {{ formatTime(row.time) }}
          </template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)" size="small">
              {{ statusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="release" label="版本" width="130" />
        <el-table-column label="统计" width="180">
          <template #default="{ row }">
            <span v-if="row.status === 'success'" class="small-text muted">
              新增 {{ row.added ?? 0 }} · 移除 {{ row.removed ?? 0 }} · 共 {{ row.total ?? 0 }}
            </span>
            <span v-else class="small-text muted">{{ row.message ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="详情" min-width="260">
          <template #default="{ row }">
            <span class="small-text muted">{{ row.error ?? row.message ?? '—' }}</span>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="暂无同步记录" />
        </template>
      </el-table>
    </el-card>
  </div>
</template>
