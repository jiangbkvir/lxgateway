<script setup lang="ts">
import { UploadFilled, Delete } from '@element-plus/icons-vue'
import type { RankItem, SourceItem } from '../types'

const gateway = useGateway()
const { platformLabel, platforms: allPlatforms } = usePlatform()
const platform = ref('kw')
const rankingQuality = ref('128k')
const keyword = ref('')
const filterType = ref('all') // all, auto, custom
const loading = ref(true)
const testDialog = ref(false)
const testTarget = ref<SourceItem | null>(null)
const testQuality = ref('128k')
const testInfo = ref(
  JSON.stringify(
    {
      musicInfo: {
        id: '',
        songmid: '',
        hash: '',
        name: '',
        singer: '',
      },
    },
    null,
    2,
  ),
)
const testResult = ref('')
const testOk = ref<boolean | null>(null)
const testing = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const uploading = ref(false)
const uploadDialog = ref(false)

const qualitys = ['128k', '320k', 'flac', 'flac24bit']
const qualityOptions = computed(() => {
  const values = new Set(qualitys)
  for (const source of gateway.sources.value ?? []) {
    for (const quality of source.platforms?.[platform.value]?.qualitys ?? []) values.add(quality)
  }
  return [...values]
})

const SAMPLE_FIELDS: Record<string, string> = {
  kw: 'songmid',
  kg: 'hash',
  tx: 'songmid',
  wy: 'id',
  mg: 'songmid',
  xm: 'songId',
  qs: 'trackId',
  sd: 'trackId',
  bili: 'bvid',
  ytb: 'videoId',
  joox: 'songId',
}
const SAMPLE_INFO: Record<string, Record<string, string>> = {
  kw: { songmid: '228908', name: '示例歌曲', singer: '示例歌手' },
  tx: { songmid: '0039MnYb0qxYhV', name: '晴天', singer: '周杰伦' },
  wy: { id: '186016', name: '晴天', singer: '周杰伦' },
}

const fillTestInfo = async (): Promise<void> => {
  const field = SAMPLE_FIELDS[platform.value] ?? 'id'
  try {
    const recent = await apiFetch(`/api/admin/records?platform=${encodeURIComponent(platform.value)}&result=success`) as {
      records?: Array<{ song?: string | null; name?: string | null }>
    }
    const record = recent.records?.[0]
    if (record?.song) {
      testInfo.value = JSON.stringify({
        musicInfo: { [field]: record.song, name: record.name ?? '', singer: '' },
      }, null, 2)
      ElMessage.success('已填入该平台最近一次成功的歌曲 ID')
      return
    }
  } catch {}
  const sample = SAMPLE_INFO[platform.value]
  if (sample) {
    testInfo.value = JSON.stringify({ musicInfo: sample }, null, 2)
    ElMessage.success('已填入示例，可直接修改为客户端中的真实歌曲信息')
    return
  }
  testInfo.value = JSON.stringify({ musicInfo: { [field]: '' } }, null, 2)
  ElMessage.info(`请填写 ${field}，示例 ID 可能随平台变化`)
}

const availablePlatforms = computed(() => {
  const present = new Set<string>()
  for (const source of gateway.sources.value ?? []) {
    for (const key of Object.keys(source.platforms ?? {})) present.add(key)
  }
  return allPlatforms.filter(item => present.has(item))
})

onMounted(async () => {
  try {
    await gateway.refreshBase()
    platform.value = availablePlatforms.value.find(item =>
      gateway.sources.value.some(source => source.platforms?.[item]),
    ) ?? 'kw'
    await loadRanking()
  } finally {
    loading.value = false
  }
})

const loadRanking = async () => {
  await gateway.refreshRanking(platform.value, rankingQuality.value)
}

const rankingMap = computed(() => new Map(
  (gateway.ranking.value?.items ?? []).map(item => [item.key, item]),
))

type SourceRow = SourceItem | Record<PropertyKey, any>
const toSource = (row: SourceRow): SourceItem => row as SourceItem

const rankingOf = (row: SourceRow): RankItem | undefined => rankingMap.value.get(toSource(row).key)

const orderedSources = computed(() => {
  const needle = keyword.value.trim().toLowerCase()
  return gateway.sources.value.filter(source => {
    if (!source.platforms?.[platform.value]) return false
    if (filterType.value === 'auto' && source.type !== 'auto') return false
    if (filterType.value === 'custom' && source.type !== 'custom') return false
    if (!needle) return true
    return [source.name, source.author, source.category, source.fileName]
      .join(' ')
      .toLowerCase()
      .includes(needle)
  }).sort((left, right) => {
    const leftRank = rankingOf(left)?.rank
    const rightRank = rankingOf(right)?.rank
    if (leftRank != null && rightRank != null) return leftRank - rightRank
    if (leftRank != null) return -1
    if (rightRank != null) return 1
    return Number(rankingOf(right)?.score ?? -999) - Number(rankingOf(left)?.score ?? -999)
  })
})

const healthOf = (row: SourceRow) => gateway.health.value?.[toSource(row).key]?.[platform.value]

const rankScore = (row: SourceRow): number => Number(rankingOf(row)?.score ?? 0)
const successCount = (row: SourceRow): number => Number(healthOf(row)?.successCount ?? 0)
const failCount = (row: SourceRow): number => Number(healthOf(row)?.failCount ?? 0)
const avgMs = (row: SourceRow): number => Number(healthOf(row)?.avgMs ?? 0)
const successRate = (row: SourceRow): number | null => {
  const success = successCount(row)
  const fail = failCount(row)
  const total = success + fail
  return total ? Math.round(success / total * 100) : null
}
const lastSuccess = (row: SourceRow): string | null => healthOf(row)?.lastSuccess ?? null
const parallelLabel = computed(() => {
  const count = Number(gateway.runtime.value?.maxParallelCandidates ?? 2)
  const delay = Number(gateway.runtime.value?.hedgeDelayMs ?? 350)
  return count > 1 ? `并发竞争 ${count} · 延迟 ${delay}ms` : '严格串行'
})

const healthLabel = (row: SourceRow): { text: string; type: 'success' | 'warning' | 'danger' } => {
  const health = healthOf(row)
  if (!health) return { text: '正常', type: 'success' }
  if (health.until && Date.parse(health.until) > Date.now()) {
    return { text: '冷却中', type: 'warning' }
  }
  if (health.failures) return { text: `失败 ${health.failures}`, type: 'danger' }
  return { text: '正常', type: 'success' }
}

const rankLabel = (row: SourceRow): string => {
  const ranking = rankingOf(row)
  if (ranking?.rank) return `#${ranking.rank}`
  if (ranking?.skipReason === 'disabled') return '停用'
  if (ranking?.skipReason === 'action') return '不支持播放地址'
  if (ranking?.skipReason === 'quality') return '音质不匹配'
  if (ranking?.skipReason === 'cooldown') return '冷却中'
  return '未排名'
}

const toggle = async (row: SourceRow): Promise<void> => {
  const source = toSource(row)
  await gateway.toggleSource(source)
  await loadRanking()
  ElMessage.success(source.enabled ? '已停用' : '已启用')
}

const openTest = (row: SourceRow): void => {
  testTarget.value = toSource(row)
  testResult.value = ''
  testOk.value = null
  testDialog.value = true
}

const runTest = async () => {
  if (!testTarget.value) return
  let info: unknown
  try {
    info = JSON.parse(testInfo.value)
  } catch {
    ElMessage.error('musicInfo JSON 格式错误')
    return
  }
  testing.value = true
  testResult.value = ''
  try {
    const result = await apiFetch('/api/admin/source/test', {
      method: 'POST',
      body: {
        key: testTarget.value.key,
        platform: platform.value,
        quality: testQuality.value,
        info,
      },
    })
    testOk.value = result.code === 0
    testResult.value = JSON.stringify(result, null, 2)
    await loadRanking()
  } finally {
    testing.value = false
  }
}

// 自定义音源上传
const acceptFile = (selected: File | null | undefined): void => {
  if (!selected) return
  if (!selected.name.toLowerCase().endsWith('.js')) {
    ElMessage.error('请选择 .js 音源脚本')
    return
  }
  selectedFile.value = selected
}
const pickFile = (event: Event): void => {
  const input = event.target as HTMLInputElement
  acceptFile(input.files?.[0])
  input.value = ''
}
const dropFile = (event: DragEvent): void => {
  acceptFile(event.dataTransfer?.files?.[0])
}
const uploadFile = async () => {
  if (!selectedFile.value) return
  uploading.value = true
  try {
    const file = selectedFile.value
    const code = await file.text()
    const result = await apiFetch('/api/admin/source/custom', {
      method: 'POST',
      body: { code, fileName: file.name },
    })
    if (result.code !== 0) {
      ElMessage.error(result.message ?? '上传失败')
      return
    }
    ElMessage.success(`已上传：${result.source?.name ?? file.name}`)
    selectedFile.value = null
    uploadDialog.value = false
    await gateway.refreshBase()
    await loadRanking()
  } finally {
    uploading.value = false
  }
}
const removeCustom = async (row: SourceRow): Promise<void> => {
  const source = toSource(row)
  try {
    await ElMessageBox.confirm(
      `确认删除自定义音源「${source.name}」？`,
      '删除音源',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  const result = await apiFetch('/api/admin/source/custom', {
    method: 'DELETE',
    body: { key: source.key },
  })
  if (result.code === 0) {
    ElMessage.success('已删除')
    await gateway.refreshBase()
    await loadRanking()
  } else {
    ElMessage.error(result.message ?? '删除失败')
  }
}
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <el-card class="gateway-card" shadow="never">
      <div class="platform-filter">
        <span class="filter-label">平台</span>
        <el-radio-group
          v-model="platform"
          class="platform-switch"
          @change="loadRanking"
        >
          <el-radio-button
            v-for="item in availablePlatforms"
            :key="item"
            :value="item"
          >
            {{ platformLabel(item) }}
          </el-radio-button>
        </el-radio-group>
      </div>

      <div class="filter-grid">
        <el-select v-model="rankingQuality" placeholder="排序音质" style="width: 130px" @change="loadRanking">
          <el-option v-for="item in qualityOptions" :key="item" :label="`按 ${item}`" :value="item" />
        </el-select>
        <el-input v-model="keyword" clearable placeholder="搜索名称、作者、文件" />
        <el-select v-model="filterType" placeholder="来源类型" style="width: 140px">
          <el-option label="全部" value="all" />
          <el-option label="自动导入" value="auto" />
          <el-option label="自定义" value="custom" />
        </el-select>
        <el-button type="primary" :icon="UploadFilled" @click="uploadDialog = true">
          添加自定义音源
        </el-button>
        <div class="muted small-text">
          共 {{ orderedSources.length }} 个音源 · 排名即实际尝试顺序 · {{ parallelLabel }}
        </div>
      </div>

      <el-table
        :data="orderedSources"
        row-key="key"
        stripe
      >
        <el-table-column label="排名" width="88" align="center">
          <template #default="{ row }">
            <el-tag
              v-if="rankingOf(row)?.rank"
              :type="rankingOf(row).rank === 1 ? 'success' : 'info'"
              size="small"
              effect="plain"
            >
              {{ rankLabel(row) }}
            </el-tag>
            <el-tooltip v-else :content="rankLabel(row)" placement="top">
              <span class="muted small-text">—</span>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column label="音源" min-width="240">
          <template #default="{ row }">
            <div class="source-cell">
              <strong>{{ row.name }}</strong>
              <span>{{ row.version || '—' }} · {{ row.author || '未知作者' }}</span>
              <span>{{ row.category }} / {{ row.fileName }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="类型" width="110">
          <template #default="{ row }">
            <el-tag :type="row.type === 'custom' ? 'warning' : 'info'" size="small" effect="plain">
              {{ row.type === 'custom' ? '自定义' : '自动导入' }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column label="音质" min-width="180">
          <template #default="{ row }">
            <div class="tag-stack">
              <el-tag
                v-for="quality in row.platforms?.[platform]?.qualitys ?? []"
                :key="quality"
                size="small"
                effect="plain"
              >
                {{ quality }}
              </el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="150">
          <template #default="{ row }">
            <div class="tag-stack">
              <el-tag :type="healthLabel(row).type" size="small">
                {{ healthLabel(row).text }}
              </el-tag>
              <el-tag :type="row.enabled ? 'success' : 'info'" size="small" effect="plain">
                {{ row.enabled ? '启用' : '停用' }}
              </el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="自动评分" min-width="220">
          <template #default="{ row }">
            <div class="health-cell">
              <span>综合分 {{ rankScore(row) }} · 实际排名 {{ rankingOf(row)?.rank ?? '—' }}</span>
              <span>
                请求音质 {{ rankingQuality }}
                → 实际 {{ rankingOf(row)?.effectiveQuality ?? '—' }}
                <template v-if="rankingOf(row)?.qualityMatch === 1">（自动降级）</template>
              </span>
              <span>成功 {{ successCount(row) }} · 失败 {{ failCount(row) }}</span>
              <span>
                成功率 {{ successRate(row) == null ? '—' : `${successRate(row)}%` }}
                · 均耗 {{ avgMs(row) || '—' }}ms
                <template v-if="rankingOf(row)?.accelerationPct > 0">
                  · 比平台均值快 {{ rankingOf(row)?.accelerationPct }}%
                </template>
              </span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="200" fixed="right">
          <template #default="{ row }">
            <el-button size="small" @click="toggle(row)">
              {{ row.enabled ? '停用' : '启用' }}
            </el-button>
            <el-button size="small" type="primary" plain @click="openTest(row)">
              测试
            </el-button>
            <el-button
              v-if="row.type === 'custom'"
              size="small"
              type="danger"
              plain
              :icon="Delete"
              @click="removeCustom(row)"
            />
          </template>
        </el-table-column>

        <template #empty>
          <el-empty description="当前平台没有匹配音源" />
        </template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="uploadDialog"
      title="添加自定义音源"
      width="min(520px, 92vw)"
      destroy-on-close
      @closed="selectedFile = null"
    >
      <div
        class="upload-panel"
        @drop.prevent="dropFile"
      >
        <div class="upload-icon">
          <el-icon><UploadFilled /></el-icon>
        </div>
        <strong>{{ selectedFile ? '已选择音源脚本' : '拖入或选择 LX 音源脚本' }}</strong>
        <p v-if="selectedFile" class="selected-file-name">{{ selectedFile.name }} · {{ Math.ceil(selectedFile.size / 1024) }} KB</p>
        <p v-else>仅支持 `.js` 文件，上传后立即启用</p>
        <el-button type="primary" plain @click="fileInput?.click()">
          {{ selectedFile ? '重新选择' : '选择文件' }}
        </el-button>
        <input
          ref="fileInput"
          hidden
          type="file"
          accept=".js,text/javascript"
          @change="pickFile"
        >
      </div>
      <template #footer>
        <el-button @click="uploadDialog = false">取消</el-button>
        <el-button
          type="primary"
          :loading="uploading"
          :disabled="!selectedFile"
          @click="uploadFile"
        >
          上传并启用
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="testDialog"
      title="测试音源"
      width="min(680px, 92vw)"
      destroy-on-close
    >
      <div class="test-meta">
        <strong>{{ testTarget?.name }}</strong>
        <span class="muted"> · {{ platformLabel(platform) }} · {{ testTarget?.fileName }}</span>
      </div>
      <el-form label-position="top">
        <el-form-item label="音质">
          <el-select v-model="testQuality" style="width: 100%">
            <el-option v-for="item in qualityOptions" :key="item" :label="item" :value="item" />
          </el-select>
        </el-form-item>
        <el-form-item label="musicInfo JSON">
          <template #label>
            <div class="test-label">
              <span>musicInfo JSON</span>
              <el-button size="small" text type="primary" @click="fillTestInfo">填入最近成功 ID / 示例</el-button>
            </div>
          </template>
          <el-input v-model="testInfo" type="textarea" :rows="8" />
        </el-form-item>
      </el-form>
      <el-alert
        v-if="testResult"
        :type="testOk ? 'success' : 'error'"
        :title="testOk ? '测试成功' : '测试失败'"
        :closable="false"
        show-icon
      />
      <pre v-if="testResult" class="json-block">{{ testResult }}</pre>
      <template #footer>
        <el-button @click="testDialog = false">关闭</el-button>
        <el-button type="primary" :loading="testing" @click="runTest">开始测试</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.health-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.test-meta {
  margin-bottom: 16px;
  font-size: 13px;
}
.test-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}
.selected-file-name {
  color: var(--el-color-primary);
  font-weight: 500;
}
</style>
