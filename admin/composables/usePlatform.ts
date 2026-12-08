export const PLATFORM_LABELS: Record<string, string> = {
  kw: '酷我音乐 kw',
  kg: '酷狗音乐 kg',
  tx: 'QQ音乐 tx',
  wy: '网易云音乐 wy',
  mg: '咪咕音乐 mg',
  xm: '虾米音乐 xm',
  qs: '汽水音乐 qs',
  bili: '哔哩哔哩 bili',
  ytb: 'YouTube ytb',
  sd: '汽水音乐 sd',
  joox: 'JOOX joox',
  local: '本地音乐 local',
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
