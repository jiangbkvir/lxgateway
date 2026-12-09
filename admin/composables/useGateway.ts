import type {
  HealthInfo,
  OverviewPayload,
  ProcessingRecord,
  RankingPayload,
  RuntimeConfigPayload,
  SourceItem,
  UpdateRecord,
} from '../types'

export const PLATFORMS = ['kw', 'kg', 'tx', 'wy', 'mg', 'xm', 'qs', 'bili', 'ytb', 'sd', 'joox']
export const QUALITYS = ['128k', '320k', 'flac', 'flac24bit']

interface SourceListPayload {
  sources?: SourceItem[]
  health?: Record<string, Record<string, HealthInfo>>
  ranking?: RankingPayload | null
}

interface UpdateListPayload {
  records?: UpdateRecord[]
}

interface RecordListPayload {
  records?: ProcessingRecord[]
}

export const useGateway = () => {
  const sources = ref<SourceItem[]>([])
  const health = ref<Record<string, Record<string, HealthInfo>>>({})
  const overview = ref<OverviewPayload>({})
  const runtime = ref<Partial<RuntimeConfigPayload>>({})
  const sourceRoute = ref('')
  const sourceUrl = ref('')
  const resolveUrl = ref('')
  const sourceOrigin = ref('')
  const updates = ref<UpdateRecord[]>([])
  const records = ref<ProcessingRecord[]>([])
  const ranking = ref<RankingPayload | null>(null)

  const refreshBase = async (): Promise<void> => {
    const [overviewData, sourceData, updateData] = await Promise.all([
      apiFetch('/api/admin/overview') as Promise<OverviewPayload & { code: number }>,
      apiFetch('/api/admin/sources') as Promise<SourceListPayload & { code: number }>,
      apiFetch('/api/admin/updates') as Promise<UpdateListPayload & { code: number }>,
    ])
    overview.value = overviewData
    runtime.value = overviewData.config ?? {}
    sourceRoute.value = overviewData.sourceRoute ?? ''
    sourceUrl.value = overviewData.sourceUrl ?? ''
    resolveUrl.value = overviewData.resolveUrl ?? ''
    sourceOrigin.value = overviewData.config?.sourceOrigin ?? ''
    sources.value = sourceData.sources ?? []
    health.value = sourceData.health ?? {}
    updates.value = updateData.records ?? []
  }

  const refreshRecords = async (params?: Record<string, string>): Promise<void> => {
    const query = new URLSearchParams(params ?? {})
    const data = await apiFetch('/api/admin/records?' + query.toString()) as RecordListPayload & { code: number }
    records.value = data.records ?? []
  }

  const refreshRanking = async (platform: string, quality = '128k'): Promise<RankingPayload | null> => {
    const query = new URLSearchParams({ platform, quality })
    const data = await apiFetch('/api/admin/sources?' + query.toString()) as SourceListPayload & { code: number }
    sources.value = data.sources ?? []
    health.value = data.health ?? {}
    ranking.value = data.ranking ?? null
    return ranking.value
  }

  const toggleSource = async (source: SourceItem): Promise<void> => {
    await apiFetch('/api/admin/source', { method: 'PATCH', body: { key: source.key, enabled: !source.enabled } })
    await refreshBase()
  }

  return {
    sources,
    health,
    overview,
    runtime,
    sourceRoute,
    sourceUrl,
    resolveUrl,
    sourceOrigin,
    updates,
    records,
    ranking,
    refreshBase,
    refreshRecords,
    refreshRanking,
    toggleSource,
  }
}
