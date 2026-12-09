export const PLATFORM_LABELS: Record<string, string> = {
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

export const PLATFORM_OPTIONS = [
  { value: 'kw', label: PLATFORM_LABELS.kw },
  { value: 'kg', label: PLATFORM_LABELS.kg },
  { value: 'tx', label: PLATFORM_LABELS.tx },
  { value: 'wy', label: PLATFORM_LABELS.wy },
  { value: 'mg', label: PLATFORM_LABELS.mg },
  { value: 'xm', label: PLATFORM_LABELS.xm },
  { value: 'qs', label: PLATFORM_LABELS.qs },
  { value: 'bili', label: PLATFORM_LABELS.bili },
  { value: 'ytb', label: PLATFORM_LABELS.ytb },
  { value: 'sd', label: PLATFORM_LABELS.sd },
  { value: 'joox', label: PLATFORM_LABELS.joox },
]

export const platformLabel = (key: unknown): string => PLATFORM_LABELS[String(key ?? '')] ?? String(key ?? '')

export const usePlatform = () => ({ platformLabel, platforms: PLATFORM_OPTIONS.map(item => item.value), platformOptions: PLATFORM_OPTIONS })
