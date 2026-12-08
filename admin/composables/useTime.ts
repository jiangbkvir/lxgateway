const pad = (value: number): string => String(value).padStart(2, '0')

// 将 ISO 时间字符串格式化为本地可读时间 YYYY-MM-DD HH:mm:ss
export const formatTime = (value: string | number | Date | null | undefined, withSeconds = true): string => {
  if (!value) return '-'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const timePart = `${pad(date.getHours())}:${pad(date.getMinutes())}${withSeconds ? `:${pad(date.getSeconds())}` : ''}`
  return `${datePart} ${timePart}`
}

export const useTime = () => ({ formatTime })
